package family.hardy.home

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import family.hardy.home.model.ConnectionMode
import family.hardy.home.model.HouseholdCapability
import family.hardy.home.model.JarvisActivity
import family.hardy.home.model.WorkspaceTab
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import family.hardy.home.model.DictationPhase
import family.hardy.home.ui.HouseholdExperience
import family.hardy.home.ui.ConnectionsDialog
import family.hardy.home.ui.theme.HardyHomeTheme
import java.io.File
import java.util.UUID

class MainActivity : ComponentActivity() {
    private val homeViewModel by viewModels<HardyHomeViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        homeViewModel.openReminderConversation(intent?.getStringExtra("reminder_conversation"))
        setContent { HardyHomeTheme { HardyHomeRoot(homeViewModel) } }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        homeViewModel.openReminderConversation(intent.getStringExtra("reminder_conversation"))
    }
    override fun onResume() {
        super.onResume()
        homeViewModel.connections.resume()
        runCatching { ReminderService.start(this) }
    }

    override fun onStop() {
        homeViewModel.stopRecordingInBackground()
        homeViewModel.connections.leaveForeground()
        super.onStop()
    }
}

@Composable
private fun HardyHomeRoot(viewModel: HardyHomeViewModel) {
    val state = viewModel.state.collectAsStateWithLifecycle().value
    val voice by viewModel.dictationState.collectAsStateWithLifecycle()
    val connectionState by viewModel.connections.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.currentProfile.id, state.capabilities) { viewModel.connections.ownerChanged() }
    val view = LocalView.current
    DisposableEffect(view, voice.phase) {
        val priorKeepScreenOn = view.keepScreenOn
        if (voice.phase == DictationPhase.Recording) view.keepScreenOn = true
        onDispose { view.keepScreenOn = priorKeepScreenOn }
    }
    val context = LocalContext.current
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) runCatching { ReminderService.start(context) }
    }
    LaunchedEffect(state.connectionMode) {
        if (state.connectionMode == family.hardy.home.model.ConnectionMode.Connected) {
            val preferences = context.getSharedPreferences("hardy_home_reminders", android.content.Context.MODE_PRIVATE)
            if (android.os.Build.VERSION.SDK_INT >= 33 && !ReminderService.allowed(context) && !preferences.getBoolean("permission_asked", false)) {
                preferences.edit().putBoolean("permission_asked", true).apply()
                notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            } else runCatching { ReminderService.start(context) }
        }
    }
    LaunchedEffect(state.currentProfile.id, state.selectedConversationId, state.workspaceTab, state.capabilities, state.sending) {
        viewModel.checkDictationDestination()
    }
    var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }
    val localNetworkLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) viewModel.enroll() else viewModel.setStatusNotice("Local network access is needed to connect to your household")
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) viewModel.addAttachment(uri) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        cameraUri?.let { if(saved) viewModel.addAttachment(Uri.parse(it), "image/jpeg") }
        cameraUri = null
    }
    val microphonePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) viewModel.toggleDictation() else viewModel.setStatusNotice("Allow microphone access to record a draft.")
    }
    val activity = if (state.connectionMode == ConnectionMode.Connected && state.workspaceTab == WorkspaceTab.Chat &&
        HouseholdCapability.ViewHouseholdStatus in state.capabilities) {
        key(state.serverUrl, state.currentProfile.id) { rememberJarvisActivity(viewModel) }
    } else JarvisActivity.Unavailable
    HouseholdExperience(state.copy(jarvisActivity = activity), viewModel,
        onPick = { runCatching { picker.launch(arrayOf("*/*")) }.onFailure { viewModel.setStatusNotice("The file picker is unavailable on this phone") } },
        onCamera = {
            runCatching {
                val directory = File(context.cacheDir, "capture").apply { mkdirs() }
                directory.listFiles()?.filter { System.currentTimeMillis()-it.lastModified() > 24*60*60*1000 }?.forEach(File::delete)
                val file = File(directory, "photo-${UUID.randomUUID()}.jpg").apply { createNewFile() }
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
                cameraUri = uri.toString(); camera.launch(uri)
            }.onFailure { viewModel.setStatusNotice("The camera is unavailable on this phone") }
        },
        dictation = voice,
        onDiscardDictation = viewModel::discardDictation,
        onConnections = viewModel.connections::open,
        onVoice = {
            if (voice.phase == DictationPhase.Idle &&
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                microphonePermission.launch(Manifest.permission.RECORD_AUDIO)
            } else {
                viewModel.toggleDictation()
            }
        },
        onEnroll = {
            if(Build.VERSION.SDK_INT >= 37 && context.checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED)
                localNetworkLauncher.launch(Manifest.permission.ACCESS_LOCAL_NETWORK) else viewModel.enroll()
        })
    if (connectionState.open && family.hardy.home.model.HouseholdCapability.Chat in state.capabilities) {
        ConnectionsDialog(connectionState, viewModel.connections)
    }
}

@Composable
private fun rememberJarvisActivity(viewModel: HardyHomeViewModel): JarvisActivity {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var activity by remember { mutableStateOf(JarvisActivity.Checking) }
    LaunchedEffect(lifecycle, viewModel) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                while (isActive) {
                    activity = try {
                        viewModel.readJarvisActivity()
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        JarvisActivity.Unavailable
                    }
                    delay(5_000L)
                }
            } finally {
                activity = JarvisActivity.Checking
            }
        }
    }
    return activity
}
