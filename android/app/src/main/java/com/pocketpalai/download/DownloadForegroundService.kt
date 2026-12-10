package com.pocketpal.download

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.ServiceCompat
import com.pocketpal.R
import com.pocketpal.download.ForegroundRunBook.Shown
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.File

@RequiresApi(34)
class DownloadForegroundService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val main = Handler(Looper.getMainLooper())
    private val entries = ForegroundEntries.process
    private lateinit var notifications: DownloadNotifications
    private lateinit var manager: NotificationManager
    private lateinit var wakeLock: PowerManager.WakeLock
    private lateinit var book: ForegroundRunBook

    private val port = object : ForegroundRunBook.Port {
        override fun enterForeground(notificationId: Int, shown: Shown) = ServiceCompat.startForeground(
            this@DownloadForegroundService,
            notificationId,
            notifications.progress(shown.title, shown.percent),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )

        override fun leaveForeground() =
            ServiceCompat.stopForeground(this@DownloadForegroundService, ServiceCompat.STOP_FOREGROUND_REMOVE)

        override fun stopIfLatest(startId: Int) {
            stopSelfResult(startId)
        }

        override fun show(notificationId: Int, shown: Shown) =
            manager.notify(notificationId, notifications.progress(shown.title, shown.percent))

        override fun cancel(notificationId: Int) = manager.cancel(notificationId)

        @SuppressLint("WakelockTimeout")
        override fun holdWakeLock() {
            if (!wakeLock.isHeld) wakeLock.acquire()
        }

        override fun releaseWakeLock() {
            if (wakeLock.isHeld) wakeLock.release()
        }

        override fun startRun(entry: ForegroundEntries.Entry) = launchRun(entry)
    }

    override fun onCreate() {
        super.onCreate()
        notifications = DownloadNotifications(this)
        manager = getSystemService(NotificationManager::class.java)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
            .apply { setReferenceCounted(false) }
        book = ForegroundRunBook(entries, port, getString(R.string.download_channel_name))
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        book.start(
            intent?.getStringExtra(KEY_DOWNLOAD_ID).orEmpty(),
            intent?.getLongExtra(KEY_TOKEN, NO_TOKEN) ?: NO_TOKEN,
            startId,
        )
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) = book.timeout()

    override fun onDestroy() {
        book.destroy()
        scope.cancel()
        super.onDestroy()
    }

    private fun launchRun(entry: ForegroundEntries.Entry) {
        Log.d(TAG, "Starting foreground run ${entry.token} for ${entry.downloadId}")
        scope.launch {
            try {
                val dao = DownloadDatabase.getInstance(applicationContext).downloadDao()
                val row = dao.getDownload(entry.downloadId)
                if (row != null) {
                    val title = File(row.destination).name
                    var posted: Shown? = null
                    fun post(downloaded: Long, total: Long) {
                        val shown = Shown(title, DownloadNotifications.percent(downloaded, total))
                        if (shown == posted) return
                        posted = shown
                        main.post { book.progress(entry.token, shown) }
                    }
                    post(row.downloadedBytes, row.totalBytes)
                    val engine = DownloadEngine.get(applicationContext)
                    ForegroundRunBook.runWithBackoff(
                        entry.signal,
                        wroteBytes = { dao.getDownload(entry.downloadId)?.stalledRuns == 0 },
                    ) {
                        engine.run(entry.downloadId, entry.signal, entry.progressIntervalMs, ::post)
                    }
                }
            } finally {
                entries.drop(entry.token)
                main.post { book.ended(entry.token) }
            }
        }
    }

    companion object {
        private const val TAG = "DownloadFgService"
        private const val WAKE_LOCK_TAG = "PocketPal:download"
        private const val NO_TOKEN = -1L
        const val KEY_DOWNLOAD_ID = "download_id"
        const val KEY_TOKEN = "token"
    }
}
