// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Nativeview",
    platforms: [.macOS(.v12)],
    products: [.library(name: "Nativeview", type: .dynamic, targets: ["Nativeview"])],
    targets: [
        .target(name: "NativeTransport", linkerSettings: [
            .linkedFramework("IOSurface"), .linkedFramework("CoreFoundation"), .linkedLibrary("bsm"),
        ]),
        .target(name: "NativeWire"),
        .target(name: "Nativeview", dependencies: ["NativeTransport", "NativeWire"]),
    ],
    swiftLanguageModes: [.v5]
)
