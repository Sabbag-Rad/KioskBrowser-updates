package com.kiosk.browser

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.net.HttpURLConnection
import java.net.URL

/**
 * Conectividad sin sondeos: escucha los avisos del sistema (callbacks) y solo avisa cuando el estado cambia.
 * Distingue tres niveles: hay red / hay Internet (red validada por Android) / responde el servidor del turnero.
 * El servidor se comprueba solo a pedido (error de carga o diagnóstico), nunca de forma periódica.
 */
class ConnectivityMonitor(context: Context, private val onChange: (State) -> Unit) {

    enum class State(val label: String) {
        NO_NETWORK("Sin red"),
        NO_INTERNET("Conectado a la red, sin acceso a Internet"),
        ONLINE("Conectado a Internet"),
    }

    enum class Server(val label: String) {
        OK("Disponible"),
        ERROR("Responde con error"),
        UNREACHABLE("No responde"),
    }

    data class ServerCheck(val status: Server, val detail: String, val time: Long)

    private val appContext = context.applicationContext
    private val cm = appContext.getSystemService(ConnectivityManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var last: State? = null
    private var registered = false

    // Llega en un hilo del sistema y muy seguido (cambios de señal): se filtra a cambios reales de estado.
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { main.post(::notifyIfChanged) }
        override fun onLost(network: Network) { main.post(::notifyIfChanged) }
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) { main.post(::notifyIfChanged) }
    }

    fun start() {
        if (registered) return
        cm.registerDefaultNetworkCallback(callback)
        registered = true
        notifyIfChanged()
    }

    fun stop() {
        if (!registered) return
        cm.unregisterNetworkCallback(callback)
        registered = false
        main.removeCallbacksAndMessages(null)
    }

    private fun notifyIfChanged() {
        if (!registered) return
        val now = state(appContext)
        if (now != last) {
            last = now
            onChange(now)
        }
    }

    companion object {
        private const val TIMEOUT_MS = 5_000

        /** Última comprobación del servidor (para el diagnóstico exportado). */
        @Volatile
        var lastServerCheck: ServerCheck? = null
            private set

        fun state(context: Context): State {
            val caps = capabilities(context) ?: return State.NO_NETWORK
            if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return State.NO_NETWORK
            return if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) State.ONLINE else State.NO_INTERNET
        }

        /** Tipo de la red activa, o null si no hay red. */
        fun transport(context: Context): String? {
            val caps = capabilities(context) ?: return null
            return when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "Datos móviles"
                else -> "Otra red"
            }
        }

        private fun capabilities(context: Context): NetworkCapabilities? {
            val cm = context.getSystemService(ConnectivityManager::class.java)
            return cm.getNetworkCapabilities(cm.activeNetwork ?: return null)
        }

        /** URL que se comprueba: la del turnero sin parámetros ni fragmento (no se envían sede, ID ni datos). */
        fun probeUrl(targetUrl: String): String =
            Uri.parse(targetUrl).buildUpon().clearQuery().fragment(null).build().toString()

        /**
         * Una petición HEAD liviana con tiempo de espera limitado. Bloquea: llamar fuera del hilo principal.
         * Cualquier respuesta < 500 significa que el servidor está vivo (un 404 o 405 también responde).
         */
        fun probeServer(targetUrl: String): ServerCheck {
            val check = try {
                val code = (URL(probeUrl(targetUrl)).openConnection() as HttpURLConnection).run {
                    requestMethod = "HEAD"
                    connectTimeout = TIMEOUT_MS
                    readTimeout = TIMEOUT_MS
                    useCaches = false
                    try {
                        responseCode
                    } finally {
                        disconnect()
                    }
                }
                ServerCheck(if (code < 500) Server.OK else Server.ERROR, "HTTP $code", System.currentTimeMillis())
            } catch (e: Exception) {
                ServerCheck(Server.UNREACHABLE, e.javaClass.simpleName, System.currentTimeMillis())
            }
            lastServerCheck = check
            return check
        }

        /** probeServer en un hilo propio; el resultado llega en el hilo principal. */
        fun checkServerAsync(targetUrl: String, done: (ServerCheck) -> Unit) {
            val main = Handler(Looper.getMainLooper())
            Thread({ probeServer(targetUrl).also { main.post { done(it) } } }, "kiosk-server-check").start()
        }
    }
}
