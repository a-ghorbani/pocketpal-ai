package com.pocketpal.download

import com.pocketpal.download.DownloadEngine.Outcome
import com.pocketpal.download.ForegroundRunBook.Companion.notificationId
import com.pocketpal.download.ForegroundRunBook.Shown
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ForegroundRunBookTest {
    private val runs = DownloadRuns()
    private val entries = ForegroundEntries(runs)
    private val port = FakePort()
    private val book = ForegroundRunBook(entries, port, PLACEHOLDER)

    private class FakePort : ForegroundRunBook.Port {
        val events = mutableListOf<String>()
        val started = mutableListOf<Long>()
        var refuseForeground = false
        var wakeLockHeld = false

        override fun enterForeground(notificationId: Int, shown: Shown) {
            if (refuseForeground) throw IllegalStateException("refused")
            events += "foreground $notificationId ${shown.title}"
        }

        override fun leaveForeground() {
            events += "leave"
        }

        override fun stopIfLatest(startId: Int) {
            events += "stop $startId"
        }

        override fun show(notificationId: Int, shown: Shown) {
            events += "show $notificationId ${shown.title} ${shown.percent}"
        }

        override fun cancel(notificationId: Int) {
            events += "cancel $notificationId"
        }

        override fun holdWakeLock() {
            wakeLockHeld = true
        }

        override fun releaseWakeLock() {
            wakeLockHeld = false
        }

        override fun startRun(entry: ForegroundEntries.Entry) {
            started += entry.token
        }
    }

    private fun end(entry: ForegroundEntries.Entry) {
        entries.drop(entry.token)
        book.ended(entry.token)
    }

    @Test
    fun firstStartEntersForegroundWithItsOwnNotificationAndRuns() {
        val x = entries.add(X, 250)

        book.start(X, x.token, 1)

        assertEquals(listOf("foreground ${notificationId(X)} $PLACEHOLDER"), port.events)
        assertEquals(listOf(x.token), port.started)
        assertTrue(port.wakeLockHeld)
    }

    @Test
    fun lastRunEndingLeavesForegroundAndStopsWithTheLatestStart() {
        val x = entries.add(X, 0)
        book.start(X, x.token, 1)
        port.events.clear()

        end(x)

        assertEquals(listOf("cancel ${notificationId(X)}", "leave", "stop 1"), port.events)
        assertFalse(port.wakeLockHeld)
    }

    @Test
    fun pauseBeforeStartStillEntersForegroundThenRunsNothing() {
        val x = entries.add(X, 0)
        runs.stop(X)

        book.start(X, x.token, 3)

        assertEquals("foreground ${notificationId(X)} $PLACEHOLDER", port.events.first())
        assertTrue(port.started.isEmpty())
        assertNull(entries.get(x.token))
        assertFalse(runs.isActive(X))
        assertEquals(listOf("leave", "stop 3"), port.events.takeLast(2))
        assertFalse(port.wakeLockHeld)
    }

    @Test
    fun startReplacedBeforeDeliveryDropsOnlyItsOwnEntry() {
        val old = entries.add(X, 0)
        runs.stop(X)
        val replacement = entries.add(X, 0)

        book.start(X, old.token, 1)
        book.start(X, replacement.token, 2)

        assertEquals(listOf(replacement.token), port.started)
        assertNull(entries.get(old.token))
        assertTrue(entries.isCurrent(replacement.token))
        assertTrue(old.signal.stopped)
        assertFalse(replacement.signal.stopped)
        assertTrue(runs.isActive(X))
    }

    @Test
    fun refusedForegroundEndsOnlyThatStart() {
        val y = entries.add(Y, 0)
        book.start(Y, y.token, 1)
        val x = entries.add(X, 0)
        port.refuseForeground = true
        port.events.clear()

        book.start(X, x.token, 2)

        assertTrue(x.signal.stopped)
        assertNull(entries.get(x.token))
        assertEquals(listOf(y.token), port.started)
        assertFalse(port.events.contains("leave"))
        assertTrue(port.wakeLockHeld)
    }

    @Test
    fun refusedFirstForegroundStopsTheService() {
        val x = entries.add(X, 0)
        port.refuseForeground = true

        book.start(X, x.token, 1)

        assertTrue(port.started.isEmpty())
        assertFalse(runs.isActive(X))
        assertEquals(listOf("leave", "stop 1"), port.events.takeLast(2))
    }

    @Test
    fun laterStartKeepsTheAnchorAndTheAnchorMovesOnlyWhenItsRunEnds() {
        val x = entries.add(X, 0)
        book.start(X, x.token, 1)
        book.progress(x.token, Shown("x.gguf", 40))
        val y = entries.add(Y, 0)

        book.start(Y, y.token, 2)
        book.progress(y.token, Shown("y.gguf", 10))
        assertEquals("foreground ${notificationId(X)} x.gguf", port.events[port.events.size - 2])
        port.events.clear()

        end(x)

        assertEquals(
            listOf("foreground ${notificationId(Y)} y.gguf", "cancel ${notificationId(X)}"),
            port.events,
        )
        port.events.clear()
        end(y)
        assertEquals(listOf("cancel ${notificationId(Y)}", "leave", "stop 2"), port.events)
    }

    @Test
    fun replacementMidRunKeepsOneNotificationForTheId() {
        val first = entries.add(X, 0)
        book.start(X, first.token, 1)
        runs.stop(X)
        val second = entries.add(X, 0)
        book.start(X, second.token, 2)
        book.progress(second.token, Shown("x.gguf", 50))
        port.events.clear()

        end(first)

        assertEquals(listOf("foreground ${notificationId(X)} x.gguf"), port.events)
        assertTrue(entries.isCurrent(second.token))
        port.events.clear()
        end(second)
        assertEquals(listOf("cancel ${notificationId(X)}", "leave", "stop 2"), port.events)
        assertFalse(runs.isActive(X))
    }

    @Test
    fun droppedReplacementRemovesTheNotificationItsPredecessorLeft() {
        val y = entries.add(Y, 0)
        book.start(Y, y.token, 1)
        val x1 = entries.add(X, 0)
        book.start(X, x1.token, 2)
        book.progress(x1.token, Shown("x.gguf", 30))
        runs.stop(X)
        val x2 = entries.add(X, 0)
        end(x1)
        assertFalse(port.events.contains("cancel ${notificationId(X)}"))
        runs.stop(X)

        book.start(X, x2.token, 3)

        assertTrue(port.events.contains("cancel ${notificationId(X)}"))
        assertNull(entries.get(x2.token))
        assertEquals(listOf(y.token, x1.token), port.started)
    }

    @Test
    fun timeoutStopsEveryRunAndStopsWithoutWaiting() {
        val x = entries.add(X, 0)
        book.start(X, x.token, 1)
        val y = entries.add(Y, 0)
        book.start(Y, y.token, 2)
        port.events.clear()

        book.timeout()

        assertTrue(x.signal.stopped)
        assertTrue(y.signal.stopped)
        assertFalse(port.wakeLockHeld)
        assertEquals(listOf("leave", "stop 2"), port.events)
        port.events.clear()
        end(x)
        assertFalse(port.events.any { it.startsWith("foreground") })
    }

    @Test
    fun destroyDropsEveryOwnedEntryAndIgnoresLateCallbacks() {
        val x = entries.add(X, 0)
        book.start(X, x.token, 1)
        port.events.clear()

        book.destroy()
        book.progress(x.token, Shown("x.gguf", 90))
        book.ended(x.token)

        assertTrue(x.signal.stopped)
        assertNull(entries.get(x.token))
        assertFalse(runs.isActive(X))
        assertEquals(listOf("cancel ${notificationId(X)}"), port.events)
        assertFalse(port.wakeLockHeld)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun rescheduledRunsBackOffDoublingToFiveMinutes() = runTest {
        val outcomes = ArrayDeque(List(7) { Outcome.RESCHEDULE } + Outcome.DONE)
        var calls = 0

        ForegroundRunBook.runWithBackoff(StopSignal(), wroteBytes = { false }) { calls++; outcomes.removeFirst() }

        assertEquals(8, calls)
        assertEquals(30_000L + 60_000 + 120_000 + 240_000 + 300_000 * 3, currentTime)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun stopEndsTheBackoffAtOnce() = runTest {
        val signal = StopSignal()
        var calls = 0
        val loop = launch {
            ForegroundRunBook.runWithBackoff(signal, wroteBytes = { false }) { calls++; Outcome.RESCHEDULE }
        }
        runCurrent()

        advanceTimeBy(1_000)
        signal.stop()
        runCurrent()

        assertTrue(loop.isCompleted)
        assertEquals(1, calls)
        assertEquals(1_000L, currentTime)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun aStoppedRunIsNotRetried() = runTest {
        val signal = StopSignal()
        var calls = 0

        ForegroundRunBook.runWithBackoff(signal, wroteBytes = { false }) {
            calls++
            signal.stop()
            Outcome.RESCHEDULE
        }

        assertEquals(1, calls)
        assertEquals(0L, currentTime)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun aRunThatWroteBytesRestartsTheBackoffAtThirtySeconds() = runTest {
        assertEquals(List(6) { 30_000L }, waitsAfterGiveUps(List(6) { true }))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun runsThatWroteNothingKeepDoublingFromTheLastReset() = runTest {
        assertEquals(
            listOf(30_000L, 60_000, 120_000, 30_000, 60_000),
            waitsAfterGiveUps(listOf(true, false, false, true, false)),
        )
    }

    @Test
    fun backoffStepRestartsOnBytesAndOtherwiseDoublesToTheCap() {
        assertEquals(30_000L, ForegroundRunBook.nextBackoffMs(null, wroteBytes = false))
        assertEquals(30_000L, ForegroundRunBook.nextBackoffMs(null, wroteBytes = true))
        assertEquals(30_000L, ForegroundRunBook.nextBackoffMs(300_000, wroteBytes = true))
        assertEquals(240_000L, ForegroundRunBook.nextBackoffMs(120_000, wroteBytes = false))
        assertEquals(300_000L, ForegroundRunBook.nextBackoffMs(240_000, wroteBytes = false))
        assertEquals(300_000L, ForegroundRunBook.nextBackoffMs(300_000, wroteBytes = false))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun TestScope.waitsAfterGiveUps(wrote: List<Boolean>): List<Long> {
        val pending = ArrayDeque(wrote)
        var lastWrote = false
        val runStarts = mutableListOf<Long>()

        ForegroundRunBook.runWithBackoff(StopSignal(), wroteBytes = { lastWrote }) {
            runStarts += currentTime
            if (pending.isEmpty()) return@runWithBackoff Outcome.DONE
            lastWrote = pending.removeFirst()
            Outcome.RESCHEDULE
        }

        return runStarts.zipWithNext { start, next -> next - start }
    }

    private companion object {
        const val PLACEHOLDER = "Model downloads"
        const val X = "download-x"
        const val Y = "download-y"
    }
}
