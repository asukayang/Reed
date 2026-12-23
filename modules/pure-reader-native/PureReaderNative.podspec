require 'json'
require 'pathname'

# Local Expo module (found through the default `./modules` autolinking directory).
# The reader core is built from Rust on macOS by tools/mobile/build-rust-ios.mjs (the
# `eas-build-pre-install` script); nothing substitutes for it on other systems.
module_dir = Pathname.new(__dir__)
framework = module_dir + 'ios' + 'vendor' + 'PureReaderNativeCore.xcframework'
header = module_dir + 'ios' + 'include' + 'pure_reader.h'

unless framework.directory? && header.file?
  raise <<~MSG.strip
    [PureReaderNative] Missing the reader core for iOS: #{framework} and #{header} must both exist.
    Build it on macOS with `node tools/mobile/build-rust-ios.mjs` (EAS runs this before dependency installation), then install pods again.
    A placeholder library is never generated on Windows or Linux.
  MSG
end

Pod::Spec.new do |s|
  s.name           = 'PureReaderNative'
  s.version        = '0.0.1'
  s.summary        = 'Pure Reader iOS host: reader core, Keychain, import and reader resources.'
  s.description    = s.summary
  s.license        = 'MIT'
  s.author         = 'Pure Reader'
  s.homepage       = 'https://github.com/expo/expo'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/expo/expo.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Same layout as Expo's own mixed pods (e.g. ExpoFileSystem): the C header is a public
  # header of this module and `DEFINES_MODULE` makes it visible to the Swift files here.
  # A static framework target cannot use SWIFT_OBJC_BRIDGING_HEADER.
  s.source_files = 'ios/**/*.swift', 'ios/include/pure_reader.h'
  # One static library per platform (device / simulator), each with the C ABI headers.
  s.vendored_frameworks = 'ios/vendor/PureReaderNativeCore.xcframework'
  # Copied as one folder, so `reader/` and `pdf/` keep their relative imports.
  s.resources = 'resources/PureReaderNativeResources.bundle'

  # Used by the Swift host itself: Keychain, NWListener, document types.
  s.frameworks = 'Security', 'Network', 'UniformTypeIdentifiers'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'OTHER_LDFLAGS' => '$(inherited) -ObjC',
  }
end
