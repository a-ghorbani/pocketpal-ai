#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>
#import <Metal/Metal.h>
#import <os/proc.h>
#import <mach/mach.h>
#import <ifaddrs.h>
#import <arpa/inet.h>
#import <sys/mman.h>
#import <sys/sysctl.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <utility>
#include <vector>

// Memory probe: writes anonymous memory up to a target and stops at the first
// pressure signal. The stop values were measured on an iPhone 13 Pro.

// The measured stops were taken at this granularity.
static const uint64_t kProbeChunkBytes = 64ull << 20;
// kern.memorystatus_level (system free memory, %): kills came at 3-8 %, a
// survivor ran at 8-9 %, and probes stopped at 14 % unharmed.
static const int kMemoryLevelStop = 15;
// Backstop only: process availability stayed high through system kills, so
// it never certifies a target on its own.
static const uint64_t kProcAvailableStopBytes = 300ull << 20;

static std::atomic<bool> gProbing{false};
// Each trip to the background, and the end of a probe's background time,
// bumps gCancels; a probe stops once it changes. A return to the foreground
// only clears gInBackground, so it can never undo a cancel a probe has yet to see.
static std::atomic<bool> gInBackground{false};
static std::atomic<uint64_t> gCancels{0};

static int readMemoryLevel(void)
{
  int level = -1;
  size_t length = sizeof(level);
  if (sysctlbyname("kern.memorystatus_level", &level, &length, NULL, 0) != 0) {
    return -1;
  }
  return level;
}

static void fillIncompressible(void *p, size_t bytes, uint64_t &x)
{
  uint64_t *words = (uint64_t *)p;
  for (size_t i = 0; i < bytes / sizeof(uint64_t); i++) {
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    words[i] = x;
  }
}

// 0 means the process has no memory limit (Simulator, iPad app on a Mac).
static bool belowProcAvailableStop(uint64_t available)
{
  return available != 0 && available < kProcAvailableStopBytes;
}

static NSDictionary *runMemoryProbe(uint64_t target, uint64_t cancels)
{
  CFAbsoluteTime t0 = CFAbsoluteTimeGetCurrent();
  const int levelStart = readMemoryLevel();
  const uint64_t availableStart = os_proc_available_memory();
  int levelLast = levelStart;
  uint64_t availableLast = availableStart;
  uint64_t written = 0;
  NSString *stop;
  std::vector<std::pair<void *, size_t>> chunks;

  if (levelStart < 0) {
    stop = @"unavailable";
  } else if (levelStart < kMemoryLevelStop || belowProcAvailableStop(availableStart)) {
    stop = @"pressure";
  } else if (gInBackground.load() || gCancels.load() != cancels) {
    stop = @"cancelled";
  } else {
    const uint64_t limit = std::min<uint64_t>(target, [NSProcessInfo processInfo].physicalMemory);
    chunks.reserve(limit / kProbeChunkBytes + 1);
    uint64_t x = 0x9E3779B97F4A7C15ULL;
    while (true) {
      const size_t size = (size_t)std::min(kProbeChunkBytes, limit - written);
      void *p = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
      if (p == MAP_FAILED) {
        stop = @"map_failed";
        break;
      }
      chunks.emplace_back(p, size);
      fillIncompressible(p, size, x);
      if (gCancels.load() != cancels) {
        stop = @"cancelled";
        break;
      }
      levelLast = readMemoryLevel();
      availableLast = os_proc_available_memory();
      if (levelLast < 0) {
        stop = @"unavailable";
        break;
      }
      if (levelLast < kMemoryLevelStop || belowProcAvailableStop(availableLast)) {
        stop = @"pressure";
        break;
      }
      written += size;
      if (written >= limit) {
        stop = written >= target ? @"target" : @"pressure";
        break;
      }
    }
  }
  for (const auto &chunk : chunks) {
    munmap(chunk.first, chunk.second);
  }

  NSLog(@"[HardwareInfo] probe target=%llu reached=%llu stop=%@ ms=%.0f level_start=%d level_last=%d "
        @"available_start=%llu available_last=%llu",
        target, written, stop, (CFAbsoluteTimeGetCurrent() - t0) * 1000, levelStart, levelLast,
        availableStart, availableLast);
  return @{@"reachedBytes": @(written), @"stop": stop};
}

@interface HardwareInfoModule : NSObject <RCTBridgeModule>
@end

@implementation HardwareInfoModule

RCT_EXPORT_MODULE(HardwareInfo)

- (instancetype)init
{
  if (self = [super init]) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
      [center addObserverForName:UIApplicationDidEnterBackgroundNotification
                          object:nil
                           queue:nil
                      usingBlock:^(NSNotification *note) {
                        gInBackground.store(true);
                        gCancels.fetch_add(1);
                      }];
      [center addObserverForName:UIApplicationWillEnterForegroundNotification
                          object:nil
                           queue:nil
                      usingBlock:^(NSNotification *note) { gInBackground.store(false); }];
    });
  }
  return self;
}

RCT_EXPORT_METHOD(getCPUInfo:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  @try {
    NSUInteger numberOfCPUCores = [[NSProcessInfo processInfo] activeProcessorCount];

    NSDictionary *result = @{
      @"cores": @(numberOfCPUCores)
    };

    resolve(result);
  } @catch (NSException *exception) {
    reject(@"error_getting_cpu_info", @"Could not retrieve CPU info", nil);
  }
}

RCT_EXPORT_METHOD(getGPUInfo:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  @try {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();

    NSString *gpuName = device ? device.name : @"Unknown";
    NSString *gpuType = @"Apple GPU (Metal)";
    BOOL supportsMetal = device != nil;

    NSDictionary *result = @{
      @"renderer": gpuName,
      @"vendor": @"Apple",
      @"version": @"Metal",
      @"hasAdreno": @NO,
      @"hasMali": @NO,
      @"hasPowerVR": @NO,
      @"supportsOpenCL": @NO,  // iOS uses Metal, not OpenCL
      @"gpuType": gpuType
    };

    resolve(result);
  } @catch (NSException *exception) {
    reject(@"error_getting_gpu_info", @"Could not retrieve GPU info", nil);
  }
}

RCT_EXPORT_METHOD(getAvailableMemory:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  @try {
    // Get available memory using os_proc_available_memory()
    uint64_t availableMemory = os_proc_available_memory();

    if (availableMemory == 0) {
      reject(@"error_getting_available_memory", @"Could not retrieve available memory", nil);
      return;
    }

    resolve(@(availableMemory));
  } @catch (NSException *exception) {
    reject(@"error_getting_available_memory", @"Could not retrieve available memory", nil);
  }
}

RCT_EXPORT_METHOD(writeMemorySnapshot:(NSString *)label
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  @try {
    task_vm_info_data_t vmInfo;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    kern_return_t result = task_info(mach_task_self(), TASK_VM_INFO,
                                     (task_info_t)&vmInfo, &count);
    uint64_t physFootprint = (result == KERN_SUCCESS) ? vmInfo.phys_footprint : 0;
    uint64_t residentSize = (result == KERN_SUCCESS) ? vmInfo.resident_size : 0;
    uint64_t internalMem = (result == KERN_SUCCESS) ? vmInfo.internal : 0;
    uint64_t compressedMem = (result == KERN_SUCCESS) ? vmInfo.compressed : 0;
    uint64_t availableMemory = os_proc_available_memory();

    // Metal GPU memory — use cached device to read the app's actual allocations
    static id<MTLDevice> metalDevice = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{ metalDevice = MTLCreateSystemDefaultDevice(); });
    uint64_t metalAllocated = metalDevice ? (uint64_t)metalDevice.currentAllocatedSize : 0;

    NSDictionary *snapshot = @{
      @"label": label,
      @"timestamp": [[NSISO8601DateFormatter new] stringFromDate:[NSDate date]],
      @"native": @{
        @"phys_footprint": @(physFootprint),
        @"resident_size": @(residentSize),
        @"internal": @(internalMem),
        @"compressed": @(compressedMem),
        @"metal_allocated": @(metalAllocated),
        @"available_memory": @(availableMemory),
      },
    };

    NSString *docsDir = NSSearchPathForDirectoriesInDomains(
      NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
    NSString *filePath = [docsDir stringByAppendingPathComponent:@"memory-snapshots.json"];

    NSMutableArray *snapshots = [NSMutableArray array];
    if ([[NSFileManager defaultManager] fileExistsAtPath:filePath]) {
      NSData *data = [NSData dataWithContentsOfFile:filePath];
      NSArray *existing = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
      if (existing) [snapshots addObjectsFromArray:existing];
    }
    [snapshots addObject:snapshot];

    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:snapshots
                                                      options:NSJSONWritingPrettyPrinted
                                                        error:nil];
    [jsonData writeToFile:filePath atomically:YES];

    resolve(@{@"label": label, @"status": @"written"});
  } @catch (NSException *exception) {
    reject(@"error_writing_memory_snapshot", @"Could not write memory snapshot", nil);
  }
}

RCT_EXPORT_METHOD(probeMemory:(double)targetBytes
                  availableFloorShare:(double)availableFloorShare
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  bool idle = false;
  if (!std::isfinite(targetBytes) || targetBytes <= 0 || !gProbing.compare_exchange_strong(idle, true)) {
    resolve(@{@"reachedBytes": @0, @"stop": @"unavailable"});
    return;
  }
  static dispatch_queue_t worker;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    worker = dispatch_queue_create(
        "ai.pocketpal.memory-probe",
        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
  });
  const uint64_t cancels = gCancels.load();
  // Background time lets a probe that the app's suspension would freeze see
  // its cancel and unmap; both ends of the task run on the main thread.
  __block UIBackgroundTaskIdentifier task = UIBackgroundTaskInvalid;
  void (^endTask)(void) = ^{
    if (task != UIBackgroundTaskInvalid) {
      [[UIApplication sharedApplication] endBackgroundTask:task];
      task = UIBackgroundTaskInvalid;
    }
  };
  dispatch_async(dispatch_get_main_queue(), ^{
    task = [[UIApplication sharedApplication] beginBackgroundTaskWithName:@"memory-probe"
                                                        expirationHandler:^{
                                                          gCancels.fetch_add(1);
                                                          endTask();
                                                        }];
    dispatch_async(worker, ^{
      NSDictionary *result = runMemoryProbe((uint64_t)targetBytes, cancels);
      gProbing.store(false);
      resolve(result);
      dispatch_async(dispatch_get_main_queue(), endTask);
    });
  });
}

// iOS has no userspace allocator-purge equivalent (the system manages
// page reclamation). Resolved as a no-op so callers don't need a
// platform check; matches the Android contract on devices where the
// bionic symbol is unavailable.
RCT_EXPORT_METHOD(purgeNativeAllocator:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  resolve(@{
    @"purged": @NO,
    @"rss_kb_before": @0,
    @"rss_kb_after": @0,
  });
}

RCT_EXPORT_METHOD(getWifiIPv4:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  struct ifaddrs *interfaces = NULL;
  if (getifaddrs(&interfaces) != 0) {
    resolve([NSNull null]);
    return;
  }
  NSString *en0Address = nil;
  NSString *en1Address = nil;
  for (struct ifaddrs *entry = interfaces; entry != NULL; entry = entry->ifa_next) {
    if (entry->ifa_addr == NULL || entry->ifa_addr->sa_family != AF_INET) {
      continue;
    }
    const struct sockaddr_in *address = (const struct sockaddr_in *)entry->ifa_addr;
    if ((ntohl(address->sin_addr.s_addr) >> 16) == 0xA9FE) {
      continue;
    }
    NSString *name = [NSString stringWithUTF8String:entry->ifa_name];
    BOOL isEn0 = en0Address == nil && [name isEqualToString:@"en0"];
    BOOL isEn1 = en1Address == nil && [name isEqualToString:@"en1"];
    if (!isEn0 && !isEn1) {
      continue;
    }
    char text[INET_ADDRSTRLEN];
    if (inet_ntop(AF_INET, &address->sin_addr, text, INET_ADDRSTRLEN) == NULL) {
      continue;
    }
    if (isEn0) {
      en0Address = [NSString stringWithUTF8String:text];
    } else {
      en1Address = [NSString stringWithUTF8String:text];
    }
  }
  freeifaddrs(interfaces);
  resolve(en0Address ?: en1Address ?: (id)[NSNull null]);
}

// Don't synthesize default module since we want to use the custom name
+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

@end

