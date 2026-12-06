package com.pocketpal.download

import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.ServiceCompat
import com.pocketpal.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.File

@RequiresApi(34)
class DownloadForegroundService : Service() {
    private class Run(val entry: ForegroundEntries.Entry, notification: Notification, title: String) {
        @Volatile
        var notification: Notification = notification

        @Volatile
        var posted: Pair<String, Int?> = title to null
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val main = Handler(Looper.getMainLooper())
    private val entries = ForegroundEntries.process
    private val runs = LinkedHashMap<Long, Run>()
    private var anchor: Run? = null
    private var latestStartId = 0

    @Volatile
    private var destroyed = false
    private lateinit var notifications: DownloadNotifications
    private lateinit var manager: NotificationManager

    override fun onCreate() {
        super.onCreate()
        notifications = DownloadNotifications(this)
        manager = getSystemService(NotificationManager::class.java)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStartId = startId
        val downloadId = intent?.getStringExtra(KEY_DOWNLOAD_ID).orEmpty()
        val token = intent?.getLongExtra(KEY_TOKEN, NO_TOKEN) ?: NO_TOKEN
        val title = getString(R.string.download_channel_name)
        val placeholder = notifications.progress(title, null)
        try {
            anchor?.let { enterForeground(it) } ?: enterForeground(notificationId(downloadId), placeholder)
        } catch (e: Exception) {
            Log.w(TAG, "startForeground refused for $downloadId: ${e.javaClass.simpleName}")
            entries.get(token)?.signal?.stop()
            entries.drop(token)
            stopWhenIdle()
            return START_NOT_STICKY
        }
        val entry = entries.get(token)
        if (entry == null || entry.signal.stopped || !entries.isCurrent(token)) {
            entries.drop(token)
            stopWhenIdle()
            return START_NOT_STICKY
        }
        val run = Run(entry, placeholder, title)
        runs[token] = run
        if (anchor == null) anchor = run
        launch(run)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        destroyed = true
        runs.values.forEach {
            it.entry.signal.stop()
            entries.drop(it.entry.token)
            manager.cancel(notificationId(it.entry.downloadId))
        }
        runs.clear()
        anchor = null
        scope.cancel()
        super.onDestroy()
    }

    private fun launch(run: Run) {
        val entry = run.entry
        Log.d(TAG, "Starting foreground run ${entry.token} for ${entry.downloadId}")
        scope.launch {
            try {
                val row = DownloadDatabase.getInstance(applicationContext).downloadDao().getDownload(entry.downloadId)
                if (row != null) {
                    val title = File(row.destination).name
                    post(run, title, row.downloadedBytes, row.totalBytes)
                    DownloadEngine.get(applicationContext)
                        .run(entry.downloadId, entry.signal, entry.progressIntervalMs) { done, total ->
                            post(run, title, done, total)
                        }
                }
            } finally {
                entries.drop(entry.token)
                main.post { onRunEnded(run) }
            }
        }
    }

    private fun post(run: Run, title: String, downloaded: Long, total: Long) {
        val shown = title to DownloadNotifications.percent(downloaded, total)
        if (shown == run.posted || destroyed) return
        run.posted = shown
        run.notification = notifications.progress(shown.first, shown.second)
        manager.notify(notificationId(run.entry.downloadId), run.notification)
    }

    private fun onRunEnded(run: Run) {
        if (destroyed) return
        runs.remove(run.entry.token)
        val downloadId = run.entry.downloadId
        if (anchor === run) {
            anchor = runs.values.firstOrNull { it.entry.downloadId == downloadId } ?: runs.values.firstOrNull()
            anchor?.let {
                try {
                    enterForeground(it)
                } catch (e: Exception) {
                    Log.w(TAG, "Foreground hand-over refused: ${e.javaClass.simpleName}")
                }
            }
        }
        if (!entries.hasCurrent(downloadId)) manager.cancel(notificationId(downloadId))
        stopWhenIdle()
    }

    private fun stopWhenIdle() {
        if (runs.isNotEmpty()) return
        anchor = null
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelfResult(latestStartId)
    }

    private fun enterForeground(run: Run) = enterForeground(notificationId(run.entry.downloadId), run.notification)

    private fun enterForeground(id: Int, notification: Notification) =
        ServiceCompat.startForeground(this, id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)

    companion object {
        private const val TAG = "DownloadFgService"
        private const val NO_TOKEN = -1L
        const val KEY_DOWNLOAD_ID = "download_id"
        const val KEY_TOKEN = "token"

        fun notificationId(downloadId: String) = downloadId.hashCode()
    }
}
