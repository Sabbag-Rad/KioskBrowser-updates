plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.kiosk.browser"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.kiosk.browser"
        minSdk = 24
        targetSdk = 35
        versionCode = 8
        versionName = "1.7"
    }

    // Firma de publicación: las propiedades viven en ~/.gradle/gradle.properties (nunca en el repo).
    // Si faltan (otro PC), el release queda sin firmar en vez de romper el build.
    val storeFile = providers.gradleProperty("KIOSK_RELEASE_STORE_FILE").orNull
    val storePass = providers.gradleProperty("KIOSK_RELEASE_STORE_PASSWORD").orNull
    val keyAlias = providers.gradleProperty("KIOSK_RELEASE_KEY_ALIAS").orNull
    val keyPass = providers.gradleProperty("KIOSK_RELEASE_KEY_PASSWORD").orNull
    val canSign = listOf(storeFile, storePass, keyAlias, keyPass).all { !it.isNullOrBlank() }
    if (canSign) {
        signingConfigs {
            create("release") {
                this.storeFile = file(storeFile!!)
                storePassword = storePass
                this.keyAlias = keyAlias
                keyPassword = keyPass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (canSign) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

// Cada assembleDebug deja una copia versionada en <proyecto>/apk/KioskBrowser-v<versión>.apk
val copyApk = tasks.register<Copy>("copyApk") {
    from(layout.buildDirectory.file("outputs/apk/debug/app-debug.apk"))
    into(rootProject.layout.projectDirectory.dir("apk"))
    rename { "KioskBrowser-v${android.defaultConfig.versionName}.apk" }
}
tasks.matching { it.name == "assembleDebug" }.configureEach { finalizedBy(copyApk) }

// El APK de publicación reemplaza al de depuración de la misma versión (mismo nombre).
val copyReleaseApk = tasks.register<Copy>("copyReleaseApk") {
    from(layout.buildDirectory.file("outputs/apk/release/app-release.apk"))
    into(rootProject.layout.projectDirectory.dir("apk"))
    rename { "KioskBrowser-v${android.defaultConfig.versionName}.apk" }
}
tasks.matching { it.name == "assembleRelease" }.configureEach { finalizedBy(copyReleaseApk) }

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1") // inyectar el monitor JS al inicio de cada documento
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303") // org.json real en pruebas JVM (el de android.jar es un stub)
}
