// JNI shim exposing bionic's mallopt(M_PURGE_ALL) to React Native.
//
// Why: on Android, scudo retains free'd pages in its arena rather
// than returning them to the kernel. After a sequence of large
// allocations and frees (e.g. loading and releasing model weights),
// the process's RSS stays high even though we hold no live data —
// enough that lowmemorykiller can reap us before the next allocation
// completes. M_PURGE_ALL madvise(MADV_DONTNEED)s fully-free pages,
// converting "freed by us, hoarded by scudo" into "returned to OS".
//
// Why dlsym: minSdkVersion is 24, but `mallopt` itself lands at
// API 26, M_PURGE at API 28, and M_PURGE_ALL at API 34. Linking
// against `mallopt` directly would break the loader on API 24/25,
// so we resolve the symbol at runtime and silently no-op on devices
// that don't expose it. We pull the option constants from
// <malloc.h> rather than hand-rolling them — the values have changed
// across NDK releases (M_PURGE_ALL was -102 in early bionic) and
// drifting from the canonical header silently degrades the call.

#include <android/log.h>
#include <dlfcn.h>
#include <jni.h>
#include <malloc.h>
#include <sys/mman.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <utility>
#include <vector>

typedef int (*mallopt_fn_t)(int, int);

// The `appmodules` target compile flags include -DLOG_TAG="ReactNative",
// which would clash if we redefined plain `LOG_TAG` here. Distinct name
// to avoid -Wmacro-redefined.
#define HW_INFO_LOG_TAG "PocketPalHardwareInfo"
#define HW_INFO_LOGI(...) \
    __android_log_print(ANDROID_LOG_INFO, HW_INFO_LOG_TAG, __VA_ARGS__)

extern "C" JNIEXPORT jboolean JNICALL
Java_com_pocketpal_HardwareInfoModule_nativePurgeAll(JNIEnv* /* env */, jobject /* this */) {
    static mallopt_fn_t mallopt_fn =
        reinterpret_cast<mallopt_fn_t>(dlsym(RTLD_DEFAULT, "mallopt"));
    if (mallopt_fn == nullptr) {
        HW_INFO_LOGI("mallopt unavailable on this device");
        return JNI_FALSE;
    }
    // Bionic mallopt returns 1 on success, 0 on unknown option.
    // Try the aggressive variant first; fall back to M_PURGE on
    // devices that ship the symbol but not the M_PURGE_ALL option.
    int rc = mallopt_fn(M_PURGE_ALL, 0);
    if (rc == 0) {
        rc = mallopt_fn(M_PURGE, 0);
        HW_INFO_LOGI("M_PURGE_ALL unsupported, fell back to M_PURGE rc=%d", rc);
    } else {
        HW_INFO_LOGI("M_PURGE_ALL rc=%d", rc);
    }
    return rc == 1 ? JNI_TRUE : JNI_FALSE;
}

// Memory probe: writes anonymous memory up to a target and stops at the first
// pressure signal, so the app learns what this phone gives it before a load.
// The stop values were measured on a Galaxy S23, a Pixel 9 and a OnePlus 6.
namespace {

// The measured stops were taken at this granularity; each landed within one
// chunk of the kill line.
constexpr int64_t kProbeChunkBytes = 64LL << 20;
// Own swap growth: incompressible pages pushed to zram are the pressure lmkd
// acts on. On phones whose swap lags, the MemAvailable floor is the stop that
// fires, so never loosen the floor on this stop's account.
constexpr long kSwapGrowthStopKb = 150L << 10;

enum ProbeStop : jlong {
    kTarget = 0,
    kPressure = 1,
    kMapFailed = 2,
    kUnavailable = 3,
    kCancelled = 4,
};

// Each pause bumps gPauses; a probe stops once it changes. A resume only
// clears gInBackground, so it can never undo a pause a probe has yet to see.
std::atomic<bool> gInBackground{false};
std::atomic<uint64_t> gPauses{0};

long readKb(const char* path, const char* key) {
    FILE* f = fopen(path, "r");
    if (f == nullptr) return -1;
    char line[256];
    const size_t keyLen = strlen(key);
    long value = -1;
    while (fgets(line, sizeof(line), f)) {
        if (strncmp(line, key, keyLen) == 0 && line[keyLen] == ':') {
            value = strtol(line + keyLen + 1, nullptr, 10);
            break;
        }
    }
    fclose(f);
    return value;
}

long ownSwapKb() { return readKb("/proc/self/status", "VmSwap"); }
long memAvailableKb() { return readKb("/proc/meminfo", "MemAvailable"); }

// xorshift64: incompressible, so zram cannot hide the pages.
void fillIncompressible(void* p, size_t bytes, uint64_t& x) {
    auto* words = static_cast<uint64_t*>(p);
    for (size_t i = 0; i < bytes / sizeof(uint64_t); i++) {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        words[i] = x;
    }
}

const char* stopName(jlong stop) {
    switch (stop) {
        case kTarget: return "target";
        case kPressure: return "pressure";
        case kMapFailed: return "map_failed";
        case kCancelled: return "cancelled";
        default: return "unavailable";
    }
}

}  // namespace

extern "C" JNIEXPORT void JNICALL
Java_com_pocketpal_HardwareInfoModule_nativeSetInBackground(JNIEnv* /* env */, jobject /* this */,
                                                            jboolean background) {
    gInBackground.store(background == JNI_TRUE);
    if (background == JNI_TRUE) gPauses.fetch_add(1);
}

// Returns {reachedBytes, stop}.
extern "C" JNIEXPORT jlongArray JNICALL
Java_com_pocketpal_HardwareInfoModule_nativeProbeMemory(JNIEnv* env, jobject /* this */,
                                                        jlong targetBytes,
                                                        jdouble availableFloorShare) {
    const uint64_t pauses = gPauses.load();
    const auto t0 = std::chrono::steady_clock::now();
    const long swapStart = ownSwapKb();
    const long availStart = memAvailableKb();
    const long totalKb = readKb("/proc/meminfo", "MemTotal");
    const long floorKb = static_cast<long>(availableFloorShare * static_cast<double>(totalKb));
    long swapLast = swapStart;
    long availLast = availStart;
    int64_t written = 0;
    jlong stop;
    std::vector<std::pair<void*, size_t>> chunks;

    if (swapStart < 0 || availStart < 0 || totalKb <= 0) {
        stop = kUnavailable;
    } else if (availStart < floorKb) {
        stop = kPressure;
    } else if (gInBackground.load() || gPauses.load() != pauses) {
        stop = kCancelled;
    } else {
        const int64_t limit = std::min<int64_t>(targetBytes, static_cast<int64_t>(totalKb) * 1024);
        chunks.reserve(static_cast<size_t>(limit / kProbeChunkBytes + 1));
        uint64_t x = 0x9E3779B97F4A7C15ULL;
        while (true) {
            const auto size = static_cast<size_t>(std::min(kProbeChunkBytes, limit - written));
            void* p = mmap(nullptr, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
            if (p == MAP_FAILED) {
                stop = kMapFailed;
                break;
            }
            chunks.emplace_back(p, size);
            fillIncompressible(p, size, x);
            if (gPauses.load() != pauses) {
                stop = kCancelled;
                break;
            }
            swapLast = ownSwapKb();
            availLast = memAvailableKb();
            if (swapLast < 0 || availLast < 0) {
                stop = kUnavailable;
                break;
            }
            if (swapLast - swapStart > kSwapGrowthStopKb || availLast < floorKb) {
                stop = kPressure;
                break;
            }
            written += static_cast<int64_t>(size);
            if (written >= limit) {
                stop = written >= targetBytes ? kTarget : kPressure;
                break;
            }
        }
    }
    for (const auto& [p, size] : chunks) munmap(p, size);

    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - t0).count();
    HW_INFO_LOGI(
        "probe target=%lld reached=%lld stop=%s ms=%lld swap_start_kb=%ld swap_last_kb=%ld "
        "avail_start_kb=%ld avail_last_kb=%ld floor_kb=%ld",
        static_cast<long long>(targetBytes), static_cast<long long>(written), stopName(stop),
        static_cast<long long>(ms), swapStart, swapLast, availStart, availLast, floorKb);

    const jlong out[2] = {static_cast<jlong>(written), stop};
    jlongArray result = env->NewLongArray(2);
    env->SetLongArrayRegion(result, 0, 2, out);
    return result;
}
