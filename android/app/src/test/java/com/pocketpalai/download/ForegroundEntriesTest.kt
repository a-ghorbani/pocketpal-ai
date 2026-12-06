package com.pocketpal.download

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ForegroundEntriesTest {
    private val runs = DownloadRuns()
    private val entries = ForegroundEntries(runs)

    @Test
    fun admittedEntryIsCurrentAndReachableByCancelRunners() {
        val entry = entries.add(ID, 250)

        assertTrue(entries.isCurrent(entry.token))
        assertTrue(entries.isRunning(ID))
        assertEquals(250L, entries.get(entry.token)?.progressIntervalMs)
        runs.stop(ID)
        assertTrue(entry.signal.stopped)
        assertFalse(entries.isRunning(ID))
    }

    @Test
    fun dropRemovesTheEntryAndUnregistersItsSignal() {
        val entry = entries.add(ID, 0)

        entries.drop(entry.token)
        entries.drop(entry.token)

        assertNull(entries.get(entry.token))
        assertFalse(entries.hasCurrent(ID))
        assertFalse(runs.isActive(ID))
    }

    @Test
    fun replacementKeepsItsEntryWhenTheOldTokenDrops() {
        val old = entries.add(ID, 0)
        val replacement = entries.add(ID, 0)

        assertFalse(entries.isCurrent(old.token))
        entries.drop(old.token)

        assertTrue(entries.isCurrent(replacement.token))
        assertTrue(entries.isRunning(ID))
        assertTrue(runs.isActive(ID))
        entries.drop(replacement.token)
        assertFalse(entries.hasCurrent(ID))
        assertFalse(runs.isActive(ID))
    }

    private companion object {
        const val ID = "download-1"
    }
}
