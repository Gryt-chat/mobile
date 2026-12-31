Pod::Spec.new do |s|
  s.name           = 'RustCore'
  s.version        = '1.0.0'
  s.summary        = 'Gryt core sessions from the Rust library, when the build carries it.'
  s.description    = 'Gryt core sessions from the Rust library, when the build carries it.'
  s.author         = 'Gryt'
  s.homepage       = 'https://gryt.chat'
  s.license        = { :type => 'PolyForm-Noncommercial-1.0.0' }
  s.platforms      = { :ios => '16.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/Gryt-chat/mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "*.swift"

  if File.exist?(File.join(__dir__, 'GrytFFI.xcframework'))
    s.vendored_frameworks = 'GrytFFI.xcframework'
    s.frameworks = 'Security', 'SystemConfiguration'
    s.pod_target_xcconfig = { 'SWIFT_INCLUDE_PATHS' => '${PODS_XCFRAMEWORKS_BUILD_DIR}/RustCore/Headers' }
  end
end
