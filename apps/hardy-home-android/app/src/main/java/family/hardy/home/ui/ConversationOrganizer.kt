package family.hardy.home.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import family.hardy.home.data.HouseholdRepository
import family.hardy.home.data.HouseholdRules
import family.hardy.home.data.displayTime
import family.hardy.home.model.*
import kotlinx.coroutines.launch
import java.util.UUID

@Composable
internal fun ConversationOrganizer(state: HouseholdUiState, repository: HouseholdRepository, edit: (String) -> Unit, close: () -> Unit) {
    var createChat by rememberSaveable { mutableStateOf(false) }
    var editor by rememberSaveable { mutableStateOf<String?>(null) }
    var target by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var creationMenuOpen by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val locked = state.sending || state.organizationBusy
    fun open(kind: String, id: String? = null) { editor = kind; target = id; error = null }

    if (HouseholdCapability.Chat in state.capabilities) {
        NavigationDrawerItem(
            label = { Text("Tasks") },
            selected = state.selectedConversationId == state.tasksConversationId,
            onClick = { if (!locked) repository.openTasks() },
            modifier = Modifier.fillMaxWidth().testTag("tasks-row").semantics { if (locked) disabled() },
        )
        state.statusNotice?.takeIf { it.startsWith("Opening Tasks") || it.startsWith("Could not open Tasks") }?.let { notice ->
            Text(notice, modifier = Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall,
                color = if (notice.startsWith("Could not")) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    OutlinedTextField(value = state.conversationQuery, onValueChange = repository::setConversationQuery,
        label = { Text("Find a conversation") }, placeholder = { Text("Search names and tags") },
        singleLine = true, modifier = Modifier.fillMaxWidth())
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Conversations", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Box {
            IconButton(onClick = { creationMenuOpen = true }, enabled = !locked,
                modifier = Modifier.testTag("conversation-create-menu").semantics { contentDescription = "Create a conversation or folder" }) {
                Text("⋮", fontSize = 24.sp)
            }
            DropdownMenu(creationMenuOpen, { creationMenuOpen = false }) {
                DropdownMenuItem(text = { Text("New chat") }, onClick = { creationMenuOpen = false; createChat = true }, enabled = !locked)
                DropdownMenuItem(text = { Text("New folder") }, onClick = { creationMenuOpen = false; open("new-folder") }, enabled = !locked)
            }
        }
    }
    val query = state.conversationQuery.trim()
    val visible = state.conversations.filter {
        it.id != state.tasksConversationId &&
            (query.isBlank() || it.title.contains(query, true) || it.tags.any { tag -> tag.contains(query, true) })
    }
    val groups = listOf<ConversationFolder?>(null) + state.folders
    groups.forEach { folder ->
        val chats = visible.filter { it.folderId == folder?.id }
        if (query.isNotBlank() && chats.isEmpty()) return@forEach
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(folder?.name ?: "Unfiled", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            if (folder != null) {
                var menu by remember(folder.id) { mutableStateOf(false) }
                Box {
                    TextButton(onClick = { menu = true }, enabled = !locked, modifier = Modifier.testTag("folder-actions:${folder.id}")) { Text("Actions") }
                    DropdownMenu(menu, { menu = false }) {
                        DropdownMenuItem(text = { Text("Rename folder") }, onClick = { menu = false; open("rename-folder", folder.id) })
                        DropdownMenuItem(text = { Text("Delete folder") }, onClick = { menu = false; open("delete-folder", folder.id) })
                    }
                }
            }
        }
        if (chats.isEmpty()) Text("No conversations", style = MaterialTheme.typography.bodySmall)
        chats.forEach { chat ->
            val starter = if (chat.isShared) state.people.firstOrNull { it.id == chat.ownerProfileId } else null
            var menu by remember(chat.id) { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                NavigationDrawerItem(
                    label = {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (starter != null) {
                                val initial = starter.initials.trim().ifEmpty { starter.displayName.trim() }.take(1).uppercase()
                                if (initial.isNotEmpty()) {
                                    Box(
                                        modifier = Modifier
                                            .defaultMinSize(minWidth = 24.dp, minHeight = 24.dp)
                                            .background(MaterialTheme.colorScheme.primary, CircleShape)
                                            .clearAndSetSemantics { contentDescription = "Started by ${starter.displayName}" },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(initial, color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelMedium)
                                    }
                                }
                            }
                            Column {
                                Text(chat.title)
                                Text(if (chat.isShared) "Household" else "Private", style = MaterialTheme.typography.labelSmall)
                                if (chat.tags.isNotEmpty()) Text(chat.tags.joinToString(" · "), style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    },
                    selected = chat.id == state.selectedConversationId,
                    onClick = { if (!state.sending) { repository.setWorkspaceTab(WorkspaceTab.Chat); repository.selectConversation(chat.id); close() } },
                    modifier = Modifier.weight(1f).testTag("chat-row:${chat.id}"),
                )
                Box {
                    TextButton(onClick = { menu = true }, enabled = !locked, modifier = Modifier.testTag("chat-actions:${chat.id}")) { Text("Actions") }
                    DropdownMenu(menu, { menu = false }) {
                        if (chat.canWrite) DropdownMenuItem(text = { Text("Rename and tags") }, onClick = { menu = false; edit(chat.id) })
                        DropdownMenuItem(text = { Text("Move") }, onClick = { menu = false; open("move-chat", chat.id) })
                        if (chat.canWrite) DropdownMenuItem(text = { Text("Delete conversation") }, onClick = { menu = false; open("delete-chat", chat.id) })
                    }
                }
            }
        }
    }
    if (visible.isEmpty() && query.isNotBlank()) Text("No conversations match.")
    if (state.fitbit.available) FitbitPanel(state.fitbit, repository)

    if (createChat) NewConversationDialog(state, onDismiss = { createChat = false }, onCreate = { title, audience, preset ->
        repository.createNamedConversation(title, audience, preset).also { if (it == null) { createChat = false; close() } }
    })
    editor?.let { kind ->
        val folder = state.folders.firstOrNull { it.id == target }
        val chat = state.conversations.firstOrNull { it.id == target }
        var name by rememberSaveable(kind, target) { mutableStateOf(folder?.name.orEmpty()) }
        var placement by rememberSaveable(kind, target) { mutableStateOf(chat?.folderId.orEmpty()) }
        val newFolderId = rememberSaveable(kind, target) { "folder-" + UUID.randomUUID() }
        val deleting = kind.startsWith("delete")
        val title = when (kind) { "new-folder" -> "New folder"; "rename-folder" -> "Rename folder"; "delete-folder" -> "Delete folder?"; "move-chat" -> "Move conversation"; else -> "Delete conversation?" }
        AlertDialog(onDismissRequest = { if (!state.organizationBusy) editor = null }, title = { Text(title) }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when {
                    kind == "move-chat" -> (listOf<ConversationFolder?>(null) + state.folders).forEach { row ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(selected = placement == row?.id.orEmpty(), onClick = { placement = row?.id.orEmpty() }, enabled = !locked)
                            TextButton(onClick = { placement = row?.id.orEmpty() }, enabled = !locked, modifier = Modifier.testTag("folder-choice:${row?.id.orEmpty()}")) { Text(row?.name ?: "Unfiled") }
                        }
                    }
                    !deleting -> OutlinedTextField(name, { name = it }, label = { Text("Folder name") }, enabled = !locked, singleLine = true)
                    kind == "delete-folder" -> Text("Conversations in this folder will return to Unfiled.")
                    else -> Text("Remove this conversation from app access? Existing files and recorded actions remain. Stop active work before removing it.")
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        }, confirmButton = {
            TextButton(enabled = !locked && (deleting || kind == "move-chat" || name.trim().length in 1..80), onClick = {
                scope.launch {
                    error = when (kind) {
                        "new-folder" -> repository.createFolder(name.trim(), newFolderId)
                        "rename-folder" -> repository.renameFolder(requireNotNull(target), name.trim())
                        "delete-folder" -> repository.deleteFolder(requireNotNull(target))
                        "move-chat" -> repository.moveConversation(requireNotNull(target), placement.ifBlank { null })
                        else -> repository.deleteConversation(requireNotNull(target))
                    }
                    if (error == null) editor = null
                }
            }) { Text(if (state.organizationBusy) "Saving…" else if (deleting) "Delete" else "Save") }
        }, dismissButton = { TextButton(onClick = { editor = null }, enabled = !state.organizationBusy) { Text("Cancel") } })
    }
}

@Composable
private fun NewConversationDialog(state: HouseholdUiState, onDismiss: () -> Unit, onCreate: suspend (String, String, String?) -> String?) {
    var title by rememberSaveable { mutableStateOf("") }
    val canShare = HouseholdRules.canCreateHouseholdConversation(state.currentProfile.role, state.capabilities)
    var audience by rememberSaveable(state.currentProfile.id) {
        mutableStateOf(HouseholdRules.newConversationAudience(state.currentProfile.role, state.capabilities))
    }
    var preset by rememberSaveable { mutableStateOf(state.selectedPresetId) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(onDismissRequest = { if (!busy) onDismiss() }, title = { Text("New conversation") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(title, { title = it }, label = { Text("Conversation name") }, enabled = !busy, singleLine = true)
            if (canShare) {
                Text("Who can see it")
                Row {
                    FilterChip(modifier = Modifier.testTag("new-chat-only-me"), selected = audience == "private", onClick = { audience = "private" }, label = { Text("Only me") }, enabled = !busy)
                    Spacer(Modifier.width(8.dp))
                    FilterChip(modifier = Modifier.testTag("new-chat-household"), selected = audience == "household", onClick = { audience = "household" }, label = { Text("Household") }, enabled = !busy)
                }
            }
            Text("Prompt flavor")
            var presetsOpen by remember { mutableStateOf(false) }
            Box {
                TextButton(onClick = { presetsOpen = true }, enabled = !busy) { Text(state.presets.firstOrNull { it.id == preset }?.label ?: "Default") }
                DropdownMenu(presetsOpen, { presetsOpen = false }) {
                    DropdownMenuItem(text = { Text("Default") }, onClick = { preset = null; presetsOpen = false })
                    state.presets.forEach { choice -> DropdownMenuItem(text = { Text(choice.label) }, onClick = { preset = choice.id; presetsOpen = false }) }
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }, confirmButton = { TextButton(enabled = !busy && title.trim().length in 1..120, onClick = {
        busy = true; scope.launch { error = onCreate(title.trim(), if (canShare) audience else "private", preset); busy = false }
    }) { Text(if (busy) "Creating…" else "Create") } }, dismissButton = { TextButton(enabled = !busy, onClick = onDismiss) { Text("Cancel") } })
}

@Composable
private fun FitbitPanel(fitbit: FitbitState, repository: HouseholdRepository) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("My Fitbit", style = MaterialTheme.typography.titleSmall)
            Text(fitbit.proximity)
            when (fitbit.dataConnection) {
                "connected" -> Text("Google Health is linked.")
                "not_connected" -> Text("Link Google Health in Connections to see stats.")
                "needs_reauthorization" -> Text("Reconnect Google Health in Connections to see stats.")
                "unknown" -> Text("Could not verify the Google Health link.")
                else -> Unit
            }
            val active = fitbit.phase in setOf("starting", "running", "stopping")
            Text(when (fitbit.phase) { "idle" -> "Ready for a sync session."; "starting" -> "Starting your Fitbit connection…"; "running" -> "Sync session running."; "stopping" -> "Finishing your sync session…"; else -> "Your Fitbit connection needs help." })
            if (active && fitbit.endsAt.isNotEmpty()) Text("Session ends ${displayTime(fitbit.endsAt)}", style = MaterialTheme.typography.labelSmall)
            TextButton(enabled = !fitbit.busy && !active, onClick = { repository.controlFitbit(true) }) { Text("Sync my Fitbit") }
            if (fitbit.phase in setOf("starting", "running")) TextButton(enabled = !fitbit.busy, onClick = { repository.controlFitbit(false) }) { Text("Stop session") }
            TextButton(onClick = repository::refreshFitbit, enabled = !fitbit.busy) { Text("Refresh Fitbit") }
            if (fitbit.notice.isNotBlank()) Text(fitbit.notice)
            Text("Session state does not confirm a successful tracker/cloud sync.", style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable
internal fun ChatChoices(state: HouseholdUiState, repository: HouseholdRepository) {
    val shared = state.conversations.firstOrNull { it.id == state.selectedConversationId }?.isShared == true
    var modesOpen by remember { mutableStateOf(false) }
    var contextOpen by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box {
            TextButton(onClick = { modesOpen = true }, enabled = !state.sending, modifier = Modifier.testTag("mode-selector")) { Text(state.interactionMode.label) }
            DropdownMenu(modesOpen, { modesOpen = false }) {
                InteractionMode.entries.filter {
                    HouseholdRules.canUseInteractionMode(it, state.currentProfile.role, state.capabilities, shared)
                }.forEach { mode ->
                    DropdownMenuItem(text = { Text(mode.label) }, modifier = Modifier.testTag("select-mode:" + mode.wire), onClick = { repository.setMode(mode); modesOpen = false })
                }
            }
        }
        if (state.currentProfile.agentId == "main") Box {
            TextButton(onClick = { contextOpen = true }, modifier = Modifier.testTag("context-selector")) { Text("Reasoning: ${state.contextMode.label}") }
            DropdownMenu(contextOpen, { contextOpen = false }) {
                ContextMode.entries.forEach { mode -> DropdownMenuItem(text = { Text(mode.label) }, modifier = Modifier.testTag("select-context:" + mode.wire), onClick = { repository.setContextMode(mode); contextOpen = false }) }
            }
        }
    }
}
