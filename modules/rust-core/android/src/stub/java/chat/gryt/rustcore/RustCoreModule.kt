package chat.gryt.rustcore

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RustCoreModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RustCore")

    Events("onEvent")

    Function("isAvailable") { false }
    Function("open") { _: String, _: String? -> false }
    Function("send") { _: String, _: String -> false }
    Function("close") { _: String -> }
  }
}
