#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <UIKit/UIKit.h>

// The reserved region API ships with the iOS 27.1 SDK. Older SDKs build a
// module that always reports no region.
#if __has_include(<UIKit/UIViewReservedRegion.h>)
#define PP_HAS_RESERVED_REGIONS 1
#else
#define PP_HAS_RESERVED_REGIONS 0
#endif

static NSString *const kRegionsChanged = @"onDisplayRegionsChange";

static id PPRegionValue(CGRect rect)
{
  if (CGRectIsNull(rect) || CGRectIsEmpty(rect)) {
    return [NSNull null];
  }
  return @{
    @"x" : @(rect.origin.x),
    @"y" : @(rect.origin.y),
    @"width" : @(rect.size.width),
    @"height" : @(rect.size.height),
  };
}

/// Covers the window without drawing or taking touches, and reports when the
/// regions the system reserves in it may have moved.
@interface PPDisplayRegionsObserverView : UIView
@property (nonatomic, copy) void (^onChange)(NSDictionary *regions);
@end

@implementation PPDisplayRegionsObserverView

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    self.userInteractionEnabled = NO;
    self.accessibilityElementsHidden = YES;
    self.backgroundColor = UIColor.clearColor;
    self.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
#if PP_HAS_RESERVED_REGIONS
    if (@available(iOS 27.1, *)) {
      __weak __typeof(self) weakSelf = self;
      [self addInteraction:[[UIHingeInteraction alloc]
                               initWithUpdateHandler:^(UIHingeInteraction *, UIHingeInteractionUpdate *) {
                                 [weakSelf setNeedsLayout];
                               }]];
      [self registerForTraitChanges:UITraitCollection.systemTraitsAffectingVerticalBarEdge
                        withHandler:^(id<UITraitEnvironment>, UITraitCollection *) {
                          [weakSelf setNeedsLayout];
                        }];
    }
#endif
  }
  return self;
}

- (void)safeAreaInsetsDidChange
{
  [super safeAreaInsetsDidChange];
  [self setNeedsLayout];
}

- (void)layoutSubviews
{
  [super layoutSubviews];
  if (self.window && self.onChange) {
    self.onChange([self regions]);
  }
}

- (NSDictionary *)regions
{
  CGRect status = CGRectNull;
  CGRect fold = CGRectNull;
#if PP_HAS_RESERVED_REGIONS
  if (@available(iOS 27.1, *)) {
    // The camera has a region of its own inside the block that also holds the
    // clock, so the largest region is the whole block.
    for (UIViewReservedRegion *region in
         [self reservedRegionsOfKind:[UIViewReservedRegionKind occlusionRegionKind]]) {
      BOOL isLarger = CGRectIsNull(status) ||
          CGRectGetWidth(region.frame) * CGRectGetHeight(region.frame) >
              CGRectGetWidth(status) * CGRectGetHeight(status);
      if (region.active && isLarger) {
        status = region.frame;
      }
    }
    for (UIViewReservedRegion *region in
         [self reservedRegionsOfKind:[UIViewReservedRegionKind divisionRegionKind]]) {
      if (region.active) {
        fold = region.frame;
        break;
      }
    }
  }
#endif
  return @{@"status" : PPRegionValue(status), @"fold" : PPRegionValue(fold)};
}

@end

@interface DisplayRegionsModule : RCTEventEmitter <RCTBridgeModule>
@end

@implementation DisplayRegionsModule {
  PPDisplayRegionsObserverView *_observer;
  NSDictionary *_regions;
  BOOL _hasListeners;
}

RCT_EXPORT_MODULE(DisplayRegions)

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

- (instancetype)init
{
  if (self = [super init]) {
    _regions = @{@"status" : [NSNull null], @"fold" : [NSNull null]};
    if (NSThread.isMainThread) {
      [self observeWindow];
    } else {
      dispatch_async(dispatch_get_main_queue(), ^{
        [self observeWindow];
      });
    }
  }
  return self;
}

- (void)invalidate
{
  [super invalidate];
  PPDisplayRegionsObserverView *observer = _observer;
  dispatch_async(dispatch_get_main_queue(), ^{
    [observer removeFromSuperview];
  });
}

- (NSArray<NSString *> *)supportedEvents
{
  return @[ kRegionsChanged ];
}

- (void)startObserving
{
  _hasListeners = YES;
}

- (void)stopObserving
{
  _hasListeners = NO;
}

- (void)observeWindow
{
  UIWindow *window = UIApplication.sharedApplication.delegate.window;
  if (!window || _observer) {
    return;
  }
  __weak __typeof(self) weakSelf = self;
  _observer = [[PPDisplayRegionsObserverView alloc] initWithFrame:window.bounds];
  _observer.onChange = ^(NSDictionary *regions) {
    [weakSelf update:regions];
  };
  [window insertSubview:_observer atIndex:0];
  [_observer layoutIfNeeded];
}

- (void)update:(NSDictionary *)regions
{
  @synchronized(self) {
    if ([regions isEqualToDictionary:_regions]) {
      return;
    }
    _regions = regions;
  }
  if (_hasListeners) {
    [self sendEventWithName:kRegionsChanged body:regions];
  }
}

// Read from the last layout pass, so the first render already has the answer.
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(getRegions)
{
  @synchronized(self) {
    return _regions;
  }
}

@end
