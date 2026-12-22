import UIKit
import Metal
import RNFBAppCheck
import FirebaseCore
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    configureGgmlMetal()

    // Initialize Firebase
    // This is used exclusively for sending model benchmarks (with user consent) to Firebase.
    // Firebase is used for App Check functionality, allowing unauthenticated users to submit their benchmark data securely.
    RNFBAppCheckModule.sharedInstance() 
    FirebaseApp.configure()

    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    return true
  }

  private func configureGgmlMetal() {
    setenv("WSP_GGML_METAL_TENSOR_DISABLE", "1", 1)
    var iOS18OrLater = false
    if #available(iOS 18.0, *) {
      iOS18OrLater = true
    }
    let supportsApple6 = iOS18OrLater && (MTLCreateSystemDefaultDevice()?.supportsFamily(.apple6) ?? false)
    if disablesGgmlMetal(iOS18OrLater: iOS18OrLater, supportsApple6: supportsApple6) {
      setenv("GGML_METAL_DEVICES", "0", 1)
      setenv("WSP_GGML_METAL_DEVICES", "0", 1)
    }
  }
}

// iOS 27 terminates apps built with its SDK that have not adopted the scene
// life cycle, so the window and incoming URLs are handled here.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate else {
      return
    }

    if let existingWindow = appDelegate.window {
      // The system can drop a background scene and reconnect it later while
      // the process lives on. Keep the running React Native instance.
      existingWindow.windowScene = windowScene
      existingWindow.makeKeyAndVisible()
      window = existingWindow
    } else {
      let newWindow = UIWindow(windowScene: windowScene)
      window = newWindow
      // Native modules still look the window up on the app delegate.
      appDelegate.window = newWindow

      var launchOptions: [UIApplication.LaunchOptionsKey: Any] = [:]
      if let url = connectionOptions.urlContexts.first?.url {
        launchOptions[.url] = url
      }
      appDelegate.reactNativeFactory?.startReactNative(
        withModuleName: "PocketPal",
        in: newWindow,
        launchOptions: launchOptions
      )
    }

    handleDeepLinks(connectionOptions.urlContexts)
  }

  // MARK: - Deep Linking Support

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    handleDeepLinks(URLContexts)
  }

  private func handleDeepLinks(_ contexts: Set<UIOpenURLContext>) {
    // Handle deep links from Shortcuts
    for context in contexts where context.url.scheme == "pocketpal" {
      NotificationCenter.default.post(
        name: NSNotification.Name("RCTOpenURLNotification"),
        object: nil,
        userInfo: ["url": context.url]
      )
    }
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
