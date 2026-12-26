package family.hardy.home.model

enum class PersonStatus {
    Available,
    Working,
    Queued,
    Paused,
    Offline,
}

enum class HouseholdCapability {
    Chat,
    VoiceInput,
    AttachImages,
    ViewHouseholdStatus,
    ViewDiagnostics,
    ManageAccess,
}

enum class ConnectionMode {
    NeedsEnrollment,
    Connecting,
    Connected,
    Error,
}

enum class JarvisActivity(val label: String) {
    Checking("Checking Jarvis…"),
    Working("Jarvis working"),
    Queued("Jarvis queued"),
    Idle("Jarvis idle"),
    Recovering("Jarvis recovering"),
    Unavailable("Jarvis status unavailable");

    companion object {
        fun fromCounts(active: Int, queued: Int, recovering: Int): JarvisActivity = when {
            active < 0 || queued < 0 || recovering !in 0..active -> Unavailable
            active > recovering -> Working
            recovering > 0 -> Recovering
            queued > 0 -> Queued
            else -> Idle
        }
    }
}

data class PersonSummary(
    val id: String,
    val displayName: String,
    val initials: String,
    val color: Long,
    val status: PersonStatus,
    val statusDetail: String,
    val role: String = "adult",
    val agentId: String = "",
)

data class ConversationSummary(
    val id: String,
    val title: String,
    val subtitle: String,
    val isShared: Boolean,
    val canWrite: Boolean = true,
    val tags: List<String> = emptyList(),
    val folderId: String? = null,
    val canReply: Boolean = canWrite,
    val agentId: String? = null,
    val ownerProfileId: String? = null,
    val updatedAtMs: Long = 0L,
)

data class PlaneAlert(val conversationId:String,val title:String,val preview:String)

internal const val TASKS_TITLE = "Tasks"
internal const val TASKS_SETUP_TITLE = "Tasks · Hardy Home setup"
internal const val TASKS_TAG = "hardy-home-tasks"

internal fun List<ConversationSummary>.findTasksConversation(): ConversationSummary? {
    val owned = filter { it.canWrite }
    val existingBeforeShared = compareBy<ConversationSummary> { it.isShared }.thenBy { it.id }
    return owned.filter { TASKS_TAG in it.tags }.minWithOrNull(existingBeforeShared)
        ?: owned.filter { it.title == TASKS_SETUP_TITLE && it.tags.isEmpty() && it.folderId == null }
            .minWithOrNull(existingBeforeShared)
}

data class ConversationFolder(val id: String, val name: String)

data class FitbitState(val available: Boolean = false, val busy: Boolean = false, val phase: String = "idle", val proximity: String = "", val dataConnection: String = "", val endsAt: String = "", val notice: String = "")

data class PromptPreset(
    val id: String,
    val label: String,
    val description: String,
)

enum class MessageRole {
    User,
    Assistant,
}

data class ChatMessage(
    val id: String,
    val role: MessageRole,
    val text: String,
    val timeLabel: String,
    val delivery: String? = null,
    val canDeleteExchange: Boolean = false,
    val steering: String? = null,
    val speakerId: String? = null,
)

data class DiagnosticsSummary(
    val gateway: String,
    val model: String,
    val gpu: String,
    val memory: String,
)

data class ImageRequest(val id: String, val state: String, val stopping: Boolean)

data class PlaneLayout(val main:String,val tasks:String,val privateChat:String,val pins:List<String>,val used:Map<String,Long>)
data class HouseholdUiState(
    val currentProfile: PersonSummary,
    val capabilities: Set<HouseholdCapability>,
    val people: List<PersonSummary>,
    val conversations: List<ConversationSummary>,
    val presets: List<PromptPreset>,
    val selectedConversationId: String,
    val selectedPresetId: String?,
    val messages: List<ChatMessage>,
    val draft: String,
    val maxActiveRuns: Int,
    val diagnostics: DiagnosticsSummary,
    val drawerOpen: Boolean = false,
    val diagnosticsVisible: Boolean = false,
    val statusNotice: String? = null,
    val imageRequests: List<ImageRequest> = emptyList(),
    val connectionMode: ConnectionMode = ConnectionMode.Connected,
    val serverUrl: String = "",
    val routeAction: String? = null,
    val routeLabel: String? = null,
    val enrollmentCode: String = "",
    val sending: Boolean = false,
    val contextMode: ContextMode = ContextMode.Fast,
    val folders: List<ConversationFolder> = emptyList(),
    val conversationQuery: String = "",
    val organizationBusy: Boolean = false,
    val fitbit: FitbitState = FitbitState(),
    val deliveryNotices: List<DeliveryNotice> = emptyList(),
    val workspaceTab: WorkspaceTab = WorkspaceTab.Chat,
    val interactionMode: InteractionMode = InteractionMode.Conversation,
    val availableViews: Set<String> = emptySet(),
    val taskWorkspace: TaskWorkspace = TaskWorkspace(),
    val steeringChat: String? = null,
    val steeringRun: String? = null,
    val stopSnapshot: String? = null,
    val workLabels: List<String> = emptyList(),
    val draftSteeringChat: String? = null,
    val draftSteeringRun: String? = null,
    val endedSteerDraft: String? = null,
    val endedSteerId: String? = null,
    val replyingToQuestionId: String? = null,
    val focus: ConversationFocus? = null,
    val attachments: List<PendingAttachment> = emptyList(),
    val artifacts: List<ArtifactCard> = emptyList(),
    val preview: MediaPreview? = null,
    val libraryScope: String = "household",
    val libraryQuery: String = "",
    val libraryLoading: Boolean = false,
    val libraryNotice: String? = null,
    val libraryUpdatedAt: String = "",
    val listEntries: List<ListEntry> = emptyList(),
    val contacts: List<ContactCard> = emptyList(),
    val contactDetail: ContactDetail? = null,
    val wikiCards: List<WikiCard> = emptyList(),
    val wikiPage: WikiPage? = null,
    val receiptReviews: List<ReceiptReviewCard> = emptyList(),
    val planes: PlaneLayout? = null,
    val jarvisActivity: JarvisActivity = JarvisActivity.Unavailable,
) {
    val tasksConversationId: String?
        get() = planes?.tasks ?: conversations.findTasksConversation()?.id
}
