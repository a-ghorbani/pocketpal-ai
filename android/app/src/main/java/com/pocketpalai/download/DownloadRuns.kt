package com.pocketpal.download

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Call
import java.util.concurrent.ConcurrentHashMap

class StopSignal {
    @Volatile
    var stopped = false
        private set

    @Volatile
    var call: Call? = null

    private val stopEvent = CompletableDeferred<Unit>()

    fun stop() {
        stopped = true
        stopEvent.complete(Unit)
        call?.cancel()
    }

    suspend fun awaitStop() = stopEvent.await()
}

class DownloadRuns {
    private val locks = ConcurrentHashMap<String, Mutex>()
    private val startLocks = ConcurrentHashMap<String, Mutex>()
    private val signals = ConcurrentHashMap<String, Set<StopSignal>>()

    suspend fun <T> withDestinationLock(destination: String, block: suspend () -> T): T =
        locks.computeIfAbsent(destination) { Mutex() }.withLock { block() }

    suspend fun <T> withStartLock(destination: String, block: suspend () -> T): T =
        startLocks.computeIfAbsent(destination) { Mutex() }.withLock { block() }

    fun register(downloadId: String): StopSignal {
        val signal = StopSignal()
        signals.merge(downloadId, setOf(signal)) { live, added -> live + added }
        return signal
    }

    fun unregister(downloadId: String, signal: StopSignal) {
        signals.computeIfPresent(downloadId) { _, live -> (live - signal).ifEmpty { null } }
    }

    fun stop(downloadId: String) {
        signals[downloadId]?.forEach { it.stop() }
    }

    fun isActive(downloadId: String): Boolean = !signals[downloadId].isNullOrEmpty()

    companion object {
        val process = DownloadRuns()
    }
}
