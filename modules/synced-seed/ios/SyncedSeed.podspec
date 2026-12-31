Pod::Spec.new do |s|
  s.name           = 'SyncedSeed'
  s.version        = '1.0.0'
  s.summary        = 'Keeps the Gryt identity seed in iCloud Keychain.'
  s.description    = 'Keeps the Gryt identity seed in iCloud Keychain, so a new or restored device has the same key.'
  s.author         = 'Gryt'
  s.homepage       = 'https://gryt.chat'
  s.license        = { :type => 'PolyForm-Noncommercial-1.0.0' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/Gryt-chat/mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
