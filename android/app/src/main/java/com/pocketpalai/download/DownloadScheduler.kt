package com.pocketpal.download

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.concurrent.futures.await
import androidx.work.ExistingWorkPolicy
import androidx.work.WorkManager

interface RunnerScheduler {
    suspend fun schedule(
        downloadId: String,
        totalBytes: Long,
        progressIntervalMs: Long = DownloadWorker.DEFAULT_PROGRESS_INTERVAL,
    )

    suspend fun cancelRunners(downloadId: String)

    suspend fun hasRunner(downloadId: String): Boolean
}

interface UidtPort {
    fun schedule(job: JobInfo): Int
    fun cancel(jobId: Int)
    fun isPending(jobId: Int): Boolean
}

interface WorkPort {
    fun enqueue(downloadId: String, progressIntervalMs: Long)
    suspend fun cancel(downloadId: String)
    suspend fun hasUnfinished(downloadId: String): Boolean
}

interface ForegroundPort {
    fun admit(downloadId: String, progressIntervalMs: Long): Boolean
    fun isRunning(downloadId: String): Boolean
}

object RunnerPolicy {
    val foregroundService: Boolean = usesForegroundService(Build.VERSION.SDK_INT, Build.MANUFACTURER)

    fun usesForegroundService(sdk: Int, manufacturer: String?): Boolean =
        sdk >= 34 && manufacturer?.trim().equals("xiaomi", ignoreCase = true)
}

class ForegroundEntries(private val runs: DownloadRuns) {
    class Entry(val token: Long, val downloadId: String, val signal: StopSignal, val progressIntervalMs: Long)

    private val entries = HashMap<Long, Entry>()
    private val current = HashMap<String, Long>()
    private var lastToken = 0L

    @Synchronized
    fun add(downloadId: String, progressIntervalMs: Long): Entry =
        Entry(++lastToken, downloadId, runs.register(downloadId), progressIntervalMs).also {
            entries[it.token] = it
            current[downloadId] = it.token
        }

    @Synchronized
    fun get(token: Long): Entry? = entries[token]

    @Synchronized
    fun isCurrent(token: Long): Boolean = entries[token]?.let { current[it.downloadId] == token } == true

    @Synchronized
    fun hasCurrent(downloadId: String): Boolean = downloadId in current

    @Synchronized
    fun isRunning(downloadId: String): Boolean =
        current[downloadId]?.let { entries[it] }?.signal?.stopped == false

    @Synchronized
    fun drop(token: Long) {
        val entry = entries.remove(token) ?: return
        current.remove(entry.downloadId, token)
        runs.unregister(entry.downloadId, entry.signal)
    }

    companion object {
        val process = ForegroundEntries(DownloadRuns.process)
    }
}

@RequiresApi(34)
class ServiceForegroundPort(
    private val context: Context,
    private val entries: ForegroundEntries = ForegroundEntries.process,
) : ForegroundPort {
    override fun admit(downloadId: String, progressIntervalMs: Long): Boolean {
        val entry = entries.add(downloadId, progressIntervalMs)
        return try {
            context.startForegroundService(
                Intent(context, DownloadForegroundService::class.java)
                    .putExtra(DownloadForegroundService.KEY_DOWNLOAD_ID, downloadId)
                    .putExtra(DownloadForegroundService.KEY_TOKEN, entry.token)
            )
            true
        } catch (e: Exception) {
            Log.w(TAG, "Foreground service refused for $downloadId: ${e.javaClass.simpleName}")
            entries.drop(entry.token)
            false
        }
    }

    override fun isRunning(downloadId: String): Boolean = entries.isRunning(downloadId)

    private companion object {
        const val TAG = "ServiceForegroundPort"
    }
}

class WorkManagerPort(context: Context) : WorkPort {
    private val workManager = WorkManager.getInstance(context)

    override fun enqueue(downloadId: String, progressIntervalMs: Long) {
        workManager.enqueueUniqueWork(
            DownloadScheduler.workName(downloadId),
            ExistingWorkPolicy.REPLACE,
            DownloadWorker.createWorkRequest(downloadId, progressIntervalMs),
        )
    }

    override suspend fun cancel(downloadId: String) {
        workManager.cancelUniqueWork(DownloadScheduler.workName(downloadId)).result.await()
    }

    override suspend fun hasUnfinished(downloadId: String): Boolean =
        workManager.getWorkInfosForUniqueWork(DownloadScheduler.workName(downloadId)).await()
            .any { !it.state.isFinished }
}

@RequiresApi(34)
class JobSchedulerUidt(private val context: Context) : UidtPort {
    private val jobs: JobScheduler by lazy {
        context.getSystemService(JobScheduler::class.java).forNamespace(NAMESPACE)
    }

    override fun schedule(job: JobInfo): Int = jobs.schedule(job)

    override fun cancel(jobId: Int) = jobs.cancel(jobId)

    override fun isPending(jobId: Int): Boolean = jobs.getPendingJob(jobId) != null

    companion object {
        const val NAMESPACE = "downloads"
    }
}

class DownloadScheduler(
    private val context: Context,
    private val runs: DownloadRuns,
    private val uidt: UidtPort = JobSchedulerUidt(context),
    private val work: WorkPort = WorkManagerPort(context),
    private val foreground: ForegroundPort = ServiceForegroundPort(context.applicationContext),
    private val foregroundRoute: Boolean = RunnerPolicy.foregroundService,
) : RunnerScheduler {

    override suspend fun schedule(downloadId: String, totalBytes: Long, progressIntervalMs: Long) {
        cancelRunners(downloadId)
        if (foregroundRoute) {
            if (!foreground.admit(downloadId, progressIntervalMs)) {
                Log.w(TAG, "Download $downloadId waits for the app to return to the foreground")
            }
            return
        }
        if (Build.VERSION.SDK_INT >= 34 && scheduleUserInitiated(downloadId, totalBytes, progressIntervalMs)) {
            return
        }
        Log.d(TAG, "Scheduling WorkManager run for $downloadId")
        work.enqueue(downloadId, progressIntervalMs)
    }

    override suspend fun cancelRunners(downloadId: String) {
        try {
            work.cancel(downloadId)
        } catch (e: Exception) {
            Log.e(TAG, "Error waiting for work cancellation of $downloadId", e)
        }
        if (Build.VERSION.SDK_INT >= 34) uidt.cancel(jobId(downloadId))
        runs.stop(downloadId)
    }

    override suspend fun hasRunner(downloadId: String): Boolean {
        if (foregroundRoute) return foreground.isRunning(downloadId)
        return runs.isActive(downloadId) ||
            (Build.VERSION.SDK_INT >= 34 && uidt.isPending(jobId(downloadId))) ||
            work.hasUnfinished(downloadId)
    }

    @RequiresApi(34)
    private fun scheduleUserInitiated(downloadId: String, totalBytes: Long, progressIntervalMs: Long): Boolean {
        val job = JobInfo.Builder(jobId(downloadId), ComponentName(context, DownloadJobService::class.java))
            .setUserInitiated(true)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(UIDT_BACKOFF_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            .setExtras(
                PersistableBundle().apply {
                    putString(DownloadJobService.KEY_DOWNLOAD_ID, downloadId)
                    putLong(DownloadJobService.KEY_PROGRESS_INTERVAL, progressIntervalMs)
                }
            )
            .apply { if (totalBytes > 0) setEstimatedNetworkBytes(totalBytes, JobInfo.NETWORK_BYTES_UNKNOWN.toLong()) }
            .build()
        val result = try {
            uidt.schedule(job)
        } catch (e: Exception) {
            Log.w(TAG, "User-initiated job refused for $downloadId", e)
            return false
        }
        Log.d(TAG, "User-initiated job for $downloadId: result $result")
        return result == JobScheduler.RESULT_SUCCESS
    }

    companion object {
        private const val TAG = "DownloadScheduler"
        private const val UIDT_BACKOFF_MS = 30_000L
        fun workName(downloadId: String) = "download_$downloadId"
        fun jobId(downloadId: String) = downloadId.hashCode()
    }
}
