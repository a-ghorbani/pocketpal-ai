package com.pocketpal.download

import android.util.Log
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The download service's runs, foreground notification and stop decisions. Main thread only.
 *
 * The foreground notification is always a live run's: moving it to another id cancels the old
 * one, so it moves only when its run ends.
 */
internal class ForegroundRunBook(
    private val entries: ForegroundEntries,
    private val port: Port,
    private val placeholderTitle: String,
) {
    data class Shown(val title: String, val percent: Int?)

    interface Port {
        fun enterForeground(notificationId: Int, shown: Shown)
        fun leaveForeground()
        fun stopIfLatest(startId: Int)
        fun show(notificationId: Int, shown: Shown)
        fun cancel(notificationId: Int)
        fun holdWakeLock()
        fun releaseWakeLock()
        fun startRun(entry: ForegroundEntries.Entry)
    }

    private class Run(val entry: ForegroundEntries.Entry, var shown: Shown)

    private val runs = LinkedHashMap<Long, Run>()
    private var anchor: Run? = null
    private var latestStartId = 0
    private var inForeground = false
    private var destroyed = false

    fun start(downloadId: String, token: Long, startId: Int) {
        latestStartId = startId
        val placeholder = Shown(placeholderTitle, null)
        try {
            val shown = anchor
            if (shown != null) {
                port.enterForeground(notificationId(shown.entry.downloadId), shown.shown)
            } else {
                port.enterForeground(notificationId(downloadId), placeholder)
            }
            inForeground = true
        } catch (e: Exception) {
            Log.w(TAG, "startForeground refused for $downloadId: ${e.javaClass.simpleName}")
            entries.get(token)?.signal?.stop()
            dropUnstarted(token, downloadId)
            return
        }
        val entry = entries.get(token)
        if (entry == null || entry.signal.stopped || !entries.isCurrent(token)) {
            dropUnstarted(token, downloadId)
            return
        }
        val run = Run(entry, placeholder)
        runs[token] = run
        if (anchor == null) anchor = run
        port.holdWakeLock()
        port.startRun(entry)
    }

    fun progress(token: Long, shown: Shown) {
        val run = runs[token] ?: return
        run.shown = shown
        port.show(notificationId(run.entry.downloadId), shown)
    }

    fun ended(token: Long) {
        if (destroyed) return
        val run = runs.remove(token) ?: return
        val downloadId = run.entry.downloadId
        if (anchor === run) {
            anchor = runs.values.firstOrNull { it.entry.downloadId == downloadId } ?: runs.values.firstOrNull()
            anchor?.takeIf { inForeground }?.let {
                try {
                    port.enterForeground(notificationId(it.entry.downloadId), it.shown)
                } catch (e: Exception) {
                    Log.w(TAG, "Foreground hand-over refused: ${e.javaClass.simpleName}")
                }
            }
        }
        releaseNotification(downloadId)
        stopWhenIdle()
    }

    fun timeout() {
        Log.w(TAG, "Foreground service time limit reached with ${runs.size} runs")
        runs.values.forEach { it.entry.signal.stop() }
        port.releaseWakeLock()
        leaveForeground()
        port.stopIfLatest(latestStartId)
    }

    fun destroy() {
        destroyed = true
        runs.values.forEach {
            it.entry.signal.stop()
            entries.drop(it.entry.token)
            port.cancel(notificationId(it.entry.downloadId))
        }
        runs.clear()
        anchor = null
        port.releaseWakeLock()
    }

    private fun dropUnstarted(token: Long, downloadId: String) {
        entries.drop(token)
        releaseNotification(downloadId)
        stopWhenIdle()
    }

    private fun releaseNotification(downloadId: String) {
        if (!entries.hasCurrent(downloadId) && runs.values.none { it.entry.downloadId == downloadId }) {
            port.cancel(notificationId(downloadId))
        }
    }

    private fun stopWhenIdle() {
        if (runs.isNotEmpty()) return
        anchor = null
        port.releaseWakeLock()
        leaveForeground()
        port.stopIfLatest(latestStartId)
    }

    private fun leaveForeground() {
        inForeground = false
        port.leaveForeground()
    }

    companion object {
        private const val TAG = "ForegroundRunBook"
        const val FIRST_BACKOFF_MS = 30_000L
        const val MAX_BACKOFF_MS = 300_000L

        fun notificationId(downloadId: String) = downloadId.hashCode()

        suspend fun runWithBackoff(
            signal: StopSignal,
            wroteBytes: suspend () -> Boolean,
            run: suspend () -> DownloadEngine.Outcome,
        ) {
            var backoffMs: Long? = null
            while (run() == DownloadEngine.Outcome.RESCHEDULE && !signal.stopped) {
                backoffMs = nextBackoffMs(backoffMs, wroteBytes())
                withTimeoutOrNull(backoffMs) { signal.awaitStop() }
                if (signal.stopped) return
            }
        }

        fun nextBackoffMs(previousMs: Long?, wroteBytes: Boolean): Long =
            if (previousMs == null || wroteBytes) FIRST_BACKOFF_MS else (previousMs * 2).coerceAtMost(MAX_BACKOFF_MS)
    }
}
