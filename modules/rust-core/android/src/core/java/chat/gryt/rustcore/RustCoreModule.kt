package chat.gryt.rustcore

import chat.gryt.core.DeviceStorage
import chat.gryt.core.GrytSession
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.File
import org.json.JSONObject

class RustCoreModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val sessions = mutableMapOf<String, Pair<GrytSession, Job>>()

  override fun definition() = ModuleDefinition {
    Name("RustCore")

    Events("onEvent")

    Function("isAvailable") { true }

    Function("open") { id: String, seedHex: String? ->
      synchronized(sessions) {
        if (id in sessions) return@Function false
        val seed = seedHex?.let { hex -> hex.chunked(2).mapNotNull { it.toIntOrNull(16)?.toByte() }.toByteArray().takeIf { it.size == 32 && hex.length == 64 } ?: return@Function false }
        val files = appContext.reactContext?.filesDir ?: return@Function false
        val session = GrytSession(storage = seed?.let { DeviceStorage(File(files, "rust-core"), it) })
        val job = scope.launch {
          session.events.collect { sendEvent("onEvent", mapOf("id" to id, "json" to it.toString())) }
        }
        sessions[id] = session to job
        true
      }
    }

    Function("send") { id: String, json: String ->
      val session = synchronized(sessions) { sessions[id]?.first } ?: return@Function false
      runCatching { session.send(JSONObject(json)) }.isSuccess
    }

    Function("close") { id: String ->
      synchronized(sessions) { sessions.remove(id) }?.let { (session, job) ->
        job.cancel()
        session.close()
      }
    }

    OnDestroy {
      synchronized(sessions) {
        sessions.values.forEach { (session, job) ->
          job.cancel()
          session.close()
        }
        sessions.clear()
      }
      scope.cancel()
    }
  }
}
