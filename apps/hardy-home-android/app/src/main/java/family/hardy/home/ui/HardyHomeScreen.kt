package family.hardy.home.ui

import android.graphics.Bitmap
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import family.hardy.home.R
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.TextButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import family.hardy.home.data.MockHouseholdRepository
import family.hardy.home.model.ArtifactCard
import family.hardy.home.model.ChatMessage
import family.hardy.home.model.ConnectionMode
import family.hardy.home.model.ConversationSummary
import family.hardy.home.model.DictationPhase
import family.hardy.home.model.DictationState
import family.hardy.home.model.HouseholdCapability
import family.hardy.home.model.HouseholdUiState
import family.hardy.home.model.JarvisActivity
import family.hardy.home.model.MessageRole
import family.hardy.home.model.PersonStatus
import family.hardy.home.model.PersonSummary
import family.hardy.home.model.PromptPreset
import family.hardy.home.model.chatImages
import family.hardy.home.model.isConversationImage
import family.hardy.home.ui.theme.BrandBlue
import family.hardy.home.ui.theme.BrandBlueSoft
import family.hardy.home.ui.theme.AppCanvas
import family.hardy.home.ui.theme.Ink
import family.hardy.home.ui.theme.MutedInk
import family.hardy.home.ui.theme.OutlineSoft
import family.hardy.home.ui.theme.Success
import family.hardy.home.ui.theme.Warning
import family.hardy.home.ui.theme.HardyHomeTheme

private val panelShape = RoundedCornerShape(22.dp)
private val previewState = MockHouseholdRepository().state.value

@Composable
fun HardyHomeScreen(
    state: HouseholdUiState,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onAttachment: () -> Unit,
    onVoiceInput: () -> Unit,
    onServerUrlChange: (String) -> Unit,
    onEnrollmentCodeChange: (String) -> Unit,
    onEnroll: () -> Unit,
    onRefresh: () -> Unit,
    onSwitchRoute: () -> Unit = {},
    loadThumbnail: suspend (ArtifactCard) -> Bitmap? = { null },
    onOpenArtifact: (ArtifactCard) -> Unit = {},
    onImageControl: (String, String) -> Unit = { _, _ -> },
    onImageRefresh: () -> Unit = {},
    onSteer: () -> Unit = {},
    onDeleteExchange: (ChatMessage) -> Unit = {},
    onSteerFollowup: (ChatMessage) -> Unit = {},
    dictation: DictationState = DictationState(),
    onDiscardDictation: () -> Unit = {},
    transcriptRail: (@Composable () -> Unit)? = null,
    projectsButton: (@Composable () -> Unit)? = null,
) {
    Surface(modifier = Modifier.fillMaxSize(), color = AppCanvas) {
        if (state.capabilities.isEmpty() && state.connectionMode != ConnectionMode.Connected) {
            EnrollmentScreen(
                state = state,
                onServerUrlChange = onServerUrlChange,
                onEnrollmentCodeChange = onEnrollmentCodeChange,
                onEnroll = onEnroll,
                onRefresh = onRefresh,
                onSwitchRoute = onSwitchRoute,
            )
        } else {
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth().weight(1f)) {
                    Box(
                        modifier = Modifier.weight(1f).fillMaxHeight(),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        key(state.selectedConversationId) {
                            val images = remember(state.artifacts, state.selectedConversationId) {
                                state.artifacts.filter { it.isConversationImage(state.selectedConversationId) }.associateBy { it.id }
                            }
                            TranscriptPanel(state.messages, images, loadThumbnail, onOpenArtifact, Modifier.widthIn(max = 760.dp).fillMaxSize(), state.currentProfile.id, onSteerFollowup, onDeleteExchange)
                        }
                    }
                    if (transcriptRail != null) {
                        VerticalDivider(color = OutlineSoft)
                        transcriptRail()
                    }
                }
                val awaitingSteer = state.messages.any { it.steering == "waiting" }
                LaunchedEffect(state.selectedConversationId, state.imageRequests.isNotEmpty(), awaitingSteer) {
                    while (state.imageRequests.isNotEmpty() || awaitingSteer) {
                        kotlinx.coroutines.delay(4000)
                        onImageRefresh()
                    }
                }
                state.imageRequests.forEach { job ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (job.stopping) "Stopping image…" else when (job.state) {
                            "pending" -> "Waiting for an idle window"
                            "rendering" -> "Drawing…"
                            else -> "Image queued"
                        })
                        if (job.state == "pending") TextButton(onClick = { onImageControl(job.id,"start") }) { Text("Start now") }
                        TextButton(enabled = !job.stopping, onClick = { onImageControl(job.id,"stop") }) { Text("Stop image") }
                    }
                }
                ChatStatusRow(state)
                if (dictation.message.isNotBlank()) {
                    Row(
                        modifier = Modifier.widthIn(max = 760.dp).fillMaxWidth().padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(dictation.message, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        if (dictation.phase == DictationPhase.Saved) {
                            TextButton(onClick = onVoiceInput) { Text("Transcribe") }
                            TextButton(onClick = onDiscardDictation) { Text("Discard") }
                        }
                    }
                }
                val target = state.steeringChat == state.selectedConversationId && state.steeringRun != null ||
                    state.draftSteeringChat == state.selectedConversationId && state.draftSteeringRun != null
                val followup = state.endedSteerDraft != null && state.draft.trim() == state.endedSteerDraft
                val steer = target && state.attachments.isEmpty() && !followup
                if (steer) TextButton(onClick = onSend, enabled = state.draft.isNotBlank() && !state.sending && !dictation.blocksSend) { Text("Send after task") }
                val sendLabel = when { followup -> "Send as follow-up"; steer -> "Steer"; target -> "Send after task"; else -> "Send" }
                Composer(state, onDraftChange, if (steer) onSteer else onSend, onAttachment, onVoiceInput, dictation, sendLabel, projectsButton)
            }
        }
    }
}

@Composable
private fun ChatStatusRow(state: HouseholdUiState) {
    val receipt = state.statusNotice ?: if (state.sending) "Sending…" else null
    val showActivity = state.planes == null && HouseholdCapability.ViewHouseholdStatus in state.capabilities
    if (receipt == null && !showActivity) return
    Row(
        modifier = Modifier.widthIn(max = 760.dp).fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (receipt != null) {
            Text(receipt, modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                color = BrandBlue, style = MaterialTheme.typography.bodySmall)
        }
        if (showActivity) {
            val activity = state.jarvisActivity
            val color = when (activity) {
                JarvisActivity.Working -> Success
                JarvisActivity.Queued, JarvisActivity.Recovering -> Warning
                else -> MutedInk
            }
            Row(modifier = Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).background(color, CircleShape))
                Text(activity.label, color = Ink, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun EnrollmentScreen(
    state: HouseholdUiState,
    onServerUrlChange: (String) -> Unit,
    onEnrollmentCodeChange: (String) -> Unit,
    onEnroll: () -> Unit,
    onRefresh: () -> Unit,
    onSwitchRoute: () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(24.dp),
    ) {
        Card(shape = panelShape, modifier = Modifier.widthIn(max = 520.dp)) {
            Column(
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.padding(24.dp),
            ) {
                if (state.routeAction != null) {
                    Text("Connect Hardy Home", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                    Text(state.serverUrl)
                    Text(state.statusNotice ?: "Connecting with your saved enrollment…", color = MutedInk)
                    Button(onClick = onRefresh) { Text("Retry connection") }
                    TextButton(onClick = onSwitchRoute) { Text(state.routeAction) }
                    return@Column
                }
                Text("Connect Hardy Home", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                Text(
                    if (state.connectionMode == ConnectionMode.Error) {
                        "Leave the code blank to retry your saved enrollment. Enter a new invitation to enroll again."
                    } else {
                        "Enter your household address and the one-time invitation for your profile. Each phone connects separately."
                    },
                    color = MutedInk,
                )
                OutlinedTextField(
                    value = state.serverUrl,
                    onValueChange = onServerUrlChange,
                    label = { Text("Household service address") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = state.enrollmentCode,
                    onValueChange = onEnrollmentCodeChange,
                    label = { Text("One-time enrollment code") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                state.statusNotice?.let { Text(it, color = if (state.connectionMode == ConnectionMode.Error) Warning else BrandBlue) }
                Button(
                    onClick = if (state.connectionMode == ConnectionMode.Error && state.enrollmentCode.isBlank()) onRefresh else onEnroll,
                    enabled = state.connectionMode != ConnectionMode.Connecting,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        when {
                            state.connectionMode == ConnectionMode.Connecting -> "Connecting…"
                            state.connectionMode == ConnectionMode.Error && state.enrollmentCode.isBlank() -> "Retry connection"
                            else -> "Enroll this device"
                        },
                    )
                }
            }
        }
    }
}

@Composable
internal fun PersonStatusStrip(state: HouseholdUiState) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        state.people.forEach { person ->
            PersonStatusCard(person, state.currentProfile.id == person.id)
        }
    }
}

@Composable
private fun PersonStatusCard(person: PersonSummary, isCurrent: Boolean) {
    Card(
        colors = CardDefaults.cardColors(containerColor = Color.White),
        shape = RoundedCornerShape(18.dp),
        border = androidx.compose.foundation.BorderStroke(
            if (isCurrent) 2.dp else 1.dp,
            if (isCurrent) BrandBlue else OutlineSoft,
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(12.dp),
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(42.dp)
                    .clip(CircleShape)
                    .background(Color(person.color)),
            ) {
                Text(person.initials, color = Color.White, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(person.displayName, fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(statusColor(person.status)),
                    )
                    Spacer(Modifier.width(5.dp))
                    Text(statusLabel(person.status), fontSize = 12.sp, color = MutedInk)
                }
            }
        }
    }
}

@Composable
private fun TranscriptPanel(
    messages: List<ChatMessage>,
    authorizedImages: Map<String, ArtifactCard>,
    loadThumbnail: suspend (ArtifactCard) -> Bitmap?,
    onOpenArtifact: (ArtifactCard) -> Unit,
    modifier: Modifier = Modifier,
    speakerId: String? = null,
    onFollowup: (ChatMessage) -> Unit = {},
    onDeleteExchange: (ChatMessage) -> Unit = {},
) {
    if (messages.isEmpty()) {
        Box(modifier = modifier, contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(painterResource(R.drawable.ic_jarvis_chat), null, tint = MutedInk, modifier = Modifier.size(26.dp))
                Text("Start a conversation", color = MutedInk, style = MaterialTheme.typography.bodyMedium)
            }
        }
    } else {
        val listState = rememberLazyListState()
        val newestMessage = remember { mutableStateOf<String?>(null) }
        val latestId = messages.last().id
        SideEffect {
            if (latestId != newestMessage.value) {
                val showingLatest = listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0
                if (newestMessage.value == null || showingLatest) listState.requestScrollToItem(0)
                newestMessage.value = latestId
            }
        }
        LazyColumn(
            state = listState,
            reverseLayout = true,
            verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.Bottom),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
            modifier = modifier,
        ) {
            items(messages.asReversed(), key = { it.id }) { message ->
                val images = remember(message, authorizedImages) { chatImages(message, authorizedImages) }
                MessageBubble(message, images, loadThumbnail, onOpenArtifact, if (message.speakerId == speakerId && message.steering == "ended") onFollowup else null, onDeleteExchange)
            }
        }
    }
}

@Composable
private fun MessageBubble(
    message: ChatMessage,
    images: List<ArtifactCard>,
    loadThumbnail: suspend (ArtifactCard) -> Bitmap?,
    onOpenArtifact: (ArtifactCard) -> Unit,
    onFollowup: ((ChatMessage) -> Unit)? = null,
    onDeleteExchange: (ChatMessage) -> Unit = {},
) {
    val fromUser = message.role == MessageRole.User
    Row(
        horizontalArrangement = if (fromUser) Arrangement.End else Arrangement.Start,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            horizontalAlignment = if (fromUser) Alignment.End else Alignment.Start,
            modifier = Modifier.widthIn(max = if (fromUser) 560.dp else 680.dp),
        ) {
            SelectionContainer {
                MarkdownMessage(
                    text = message.text,
                    color = if (fromUser) Color.White else Ink,
                    fontSize = 16.sp,
                    lineHeight = 24.sp,
                    modifier = Modifier
                        .clip(
                            RoundedCornerShape(
                                topStart = 18.dp,
                                topEnd = 18.dp,
                                bottomStart = if (fromUser) 18.dp else 4.dp,
                                bottomEnd = if (fromUser) 4.dp else 18.dp,
                            ),
                        )
                        .background(if (fromUser) BrandBlue else Color.White)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                )
            }
            images.forEach { artifact ->
                key(artifact.id) {
                    ChatImageThumbnail(artifact, loadThumbnail, onOpenArtifact, Modifier.padding(top = 6.dp))
                }
            }
            if (onFollowup != null) TextButton(onClick = { onFollowup(message) }) { Text("Send as follow-up") }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(listOfNotNull(message.timeLabel.takeIf { it.isNotBlank() }, message.delivery).joinToString(" · "), color = MutedInk, fontSize = 11.sp)
                if (fromUser && message.canDeleteExchange) {
                    Text("Delete exchange", color = BrandBlue, fontSize = 12.sp,
                        modifier = Modifier.clickable { onDeleteExchange(message) }.padding(horizontal = 10.dp, vertical = 8.dp))
                }
            }
        }
    }
}

@Composable
internal fun DiagnosticsPanel(state: HouseholdUiState) {
    Card(
        colors = CardDefaults.cardColors(containerColor = Color(0xFF172033)),
        shape = panelShape,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Text("Diagnostics", color = Color(0xFF9FB4FF), fontWeight = FontWeight.Bold)
            Text(state.diagnostics.gateway, color = Color.White)
            Text(state.diagnostics.model, color = Color.White)
            Text(state.diagnostics.gpu, color = Color.White)
            Text(state.diagnostics.memory, color = Color.White)
            val running = state.people.count { it.status == PersonStatus.Working }
            val queued = state.people.count { it.status == PersonStatus.Queued }
            Text("$running / ${state.maxActiveRuns} running · $queued queued", color = Color(0xFFFFC77D))
        }
    }
}

@Composable
private fun Composer(
    state: HouseholdUiState,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onAttachment: () -> Unit,
    onVoiceInput: () -> Unit,
    dictation: DictationState,
    sendLabel: String,
    projectsButton: (@Composable () -> Unit)?,
) {
    val focusManager = LocalFocusManager.current
    val writable = state.conversations.firstOrNull { it.id == state.selectedConversationId }?.canReply != false
    val canSend = !dictation.blocksSend && !state.sending && writable &&
        (state.draft.isNotBlank() || state.attachments.isNotEmpty()) && HouseholdCapability.Chat in state.capabilities
    val canEdit = !state.sending && writable
    Surface(color = Color.White) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxWidth()) {
            HorizontalDivider(color = OutlineSoft)
            Row(
                Modifier.fillMaxWidth().padding(start = if (projectsButton == null) 12.dp else 2.dp, end = 10.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                projectsButton?.invoke()
                Row(
                    modifier = Modifier.weight(1f)
                        .border(BorderStroke(1.dp, OutlineSoft), RoundedCornerShape(18.dp))
                        .padding(horizontal = 3.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (HouseholdCapability.AttachImages in state.capabilities && canEdit && !dictation.blocksSend) {
                        IconButton(onClick = onAttachment) {
                            Icon(painterResource(R.drawable.ic_jarvis_add), "Attach a file", tint = MutedInk)
                        }
                    }
                    BasicTextField(
                        value = state.draft, onValueChange = onDraftChange, enabled = canEdit,
                        maxLines = 5, textStyle = MaterialTheme.typography.bodyLarge.copy(color = Ink),
                        cursorBrush = SolidColor(BrandBlue), modifier = Modifier.weight(1f),
                        keyboardActions = KeyboardActions(onDone = {
                            if (canSend) onSend()
                            focusManager.clearFocus()
                        }),
                        decorationBox = { field ->
                            Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 6.dp, vertical = 8.dp),
                                contentAlignment = Alignment.CenterStart) {
                                if (state.draft.isEmpty()) Text("Message Jarvis…", color = MutedInk,
                                    style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                field()
                            }
                        },
                    )
                    if (HouseholdCapability.VoiceInput in state.capabilities && canEdit) {
                        when (dictation.phase) {
                            DictationPhase.Recording -> TextButton(onClick = onVoiceInput) { Text("Stop") }
                            DictationPhase.Idle -> IconButton(onClick = onVoiceInput) {
                                Icon(painterResource(R.drawable.ic_jarvis_mic), "Start recording", tint = MutedInk)
                            }
                            DictationPhase.Transcribing, DictationPhase.Saved -> Unit
                        }
                    }
                    if (sendLabel == "Send") {
                        IconButton(onClick = onSend, enabled = canSend) {
                            Box(Modifier.size(36.dp).background(
                                if (canSend) BrandBlue else AppCanvas, RoundedCornerShape(13.dp)),
                                contentAlignment = Alignment.Center) {
                                Icon(painterResource(R.drawable.ic_jarvis_send), "Send",
                                    tint = if (canSend) Color.White else MutedInk, modifier = Modifier.size(20.dp))
                            }
                        }
                    } else {
                        Button(onClick = onSend, enabled = canSend, contentPadding = PaddingValues(horizontal = 10.dp)) {
                            Text(sendLabel)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ConversationDrawerContent(
    state: HouseholdUiState,
    onNewConversation: () -> Unit,
    onNewSharedConversation: () -> Unit,
    onConversationSelected: (String) -> Unit,
    onPresetSelected: (String) -> Unit,
    onEditConversation: (String) -> Unit,
) {
    Button(
        onClick = onNewConversation,
        enabled = !state.sending,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
    ) {
        Text("New private chat")
    }
    if (state.currentProfile.role != "child") {
        OutlinedButton(
            onClick = onNewSharedConversation,
            enabled = !state.sending,
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp),
        ) {
            Text("New household chat")
        }
    }
    RailHeading("CONVERSATIONS")
    state.conversations.forEach { conversation ->
        ConversationRow(
            conversation = conversation,
            selected = conversation.id == state.selectedConversationId,
            enabled = !state.sending,
            onClick = { onConversationSelected(conversation.id) },
            onEdit = if (conversation.canWrite) { { onEditConversation(conversation.id) } } else null,
        )
    }
    if (state.presets.isNotEmpty()) {
        RailHeading("PROMPT FLAVORS")
        state.presets.forEach { preset ->
            PresetRow(
                preset = preset,
                selected = preset.id == state.selectedPresetId,
                enabled = !state.sending,
                onClick = { onPresetSelected(preset.id) },
            )
        }
    }
    Text(
        "Your profile and private conversations belong to you. Shared conversations and household lists are visible to your household.",
        color = MutedInk,
        style = MaterialTheme.typography.bodySmall,
        modifier = Modifier.padding(vertical = 8.dp),
    )
}

@Composable
private fun RailHeading(text: String) {
    Text(text, color = MutedInk, fontWeight = FontWeight.Bold, fontSize = 11.sp, modifier = Modifier.padding(top = 12.dp, bottom = 2.dp))
}

@Composable
private fun ConversationRow(
    conversation: ConversationSummary,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    onEdit: (() -> Unit)?,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) BrandBlueSoft else Color.Transparent)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(12.dp),
    ) {
        Text(if (conversation.isShared) "âŒ‚" else "â—¯", color = if (selected) BrandBlue else MutedInk)
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(conversation.title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
            if (conversation.tags.isNotEmpty()) {
                Text(conversation.tags.joinToString(" · "), maxLines = 2, overflow = TextOverflow.Ellipsis,
                    color = MutedInk, fontSize = 11.sp)
            }
            Text(conversation.subtitle, maxLines = 1, overflow = TextOverflow.Ellipsis, color = MutedInk, fontSize = 11.sp)
        }
        if (onEdit != null) TextButton(onClick = onEdit, enabled = enabled) { Text("Edit") }
    }
}

@Composable
private fun PresetRow(preset: PromptPreset, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .border(1.dp, if (selected) BrandBlue else OutlineSoft, RoundedCornerShape(14.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(12.dp),
    ) {
        Text(preset.label, fontWeight = FontWeight.SemiBold)
        Text(preset.description, color = MutedInk, style = MaterialTheme.typography.bodySmall)
    }
}

private fun statusColor(status: PersonStatus): Color = when (status) {
    PersonStatus.Available -> Success
    PersonStatus.Working -> BrandBlue
    PersonStatus.Queued -> Warning
    PersonStatus.Paused -> Warning
    PersonStatus.Offline -> Color(0xFF9AA1AF)
}

private fun statusLabel(status: PersonStatus): String = when (status) {
    PersonStatus.Available -> "Ready"
    PersonStatus.Working -> "Working"
    PersonStatus.Queued -> "Queued"
    PersonStatus.Paused -> "Paused"
    PersonStatus.Offline -> "Offline"
}

@Preview(widthDp = 390, heightDp = 800, showBackground = true)
@Preview(widthDp = 1100, heightDp = 720, showBackground = true)
@Composable
private fun HardyHomeChatPreview() {
    HardyHomeTheme {
        HardyHomeScreen(
            state = previewState,
            onDraftChange = {},
            onSend = {},
            onAttachment = {},
            onVoiceInput = {},
            onServerUrlChange = {},
            onEnrollmentCodeChange = {},
            onEnroll = {},
            onRefresh = {},
        )
    }
}
