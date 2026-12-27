// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Dictation",
    platforms: [.macOS(.v12)],
    products: [.library(name: "Dictation", type: .dynamic, targets: ["Dictation"])],
    dependencies: [],
    targets: [
        .target(name: "Dictation", linkerSettings: [
            .linkedFramework("AVFoundation"),
            .linkedFramework("Speech"),
        ]),
    ],
    swiftLanguageModes: [.v5]
)
