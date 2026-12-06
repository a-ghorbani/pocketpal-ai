package com.pocketpal.download

import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ServiceForegroundPortTest {
    private val runs = DownloadRuns()
    private val entries = ForegroundEntries(runs)

    private class RecordingContext(private val refuse: Boolean) :
        ContextWrapper(ApplicationProvider.getApplicationContext<Context>()) {
        val started = mutableListOf<Intent>()

        override fun startForegroundService(service: Intent): ComponentName? {
            started += service
            if (refuse) throw IllegalStateException("start not allowed")
            return service.component
        }
    }

    @Test
    fun refusedStartLeavesNoEntryAndNoSignal() {
        val context = RecordingContext(refuse = true)
        val port = ServiceForegroundPort(context, entries)

        assertFalse(port.admit(ID, 250))

        assertNull(entries.get(context.started.single().getLongExtra(DownloadForegroundService.KEY_TOKEN, -1)))
        assertFalse(port.isRunning(ID))
        assertFalse(entries.hasCurrent(ID))
        assertFalse(runs.isActive(ID))
    }

    @Test
    fun acceptedStartCarriesTheEntryTokenAndKeepsTheEntry() {
        val context = RecordingContext(refuse = false)
        val port = ServiceForegroundPort(context, entries)

        assertTrue(port.admit(ID, 250))

        val intent = context.started.single()
        assertEquals(DownloadForegroundService::class.java.name, intent.component?.className)
        assertEquals(ID, intent.getStringExtra(DownloadForegroundService.KEY_DOWNLOAD_ID))
        val token = intent.getLongExtra(DownloadForegroundService.KEY_TOKEN, -1)
        val entry = entries.get(token)
        assertNotNull(entry)
        assertEquals(ID, entry?.downloadId)
        assertTrue(entries.isCurrent(token))
        assertTrue(port.isRunning(ID))
        assertTrue(runs.isActive(ID))
    }

    private companion object {
        const val ID = "download-1"
    }
}
