package family.hardy.home.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import family.hardy.home.R
import family.hardy.home.ui.theme.BrandBlue
import family.hardy.home.ui.theme.BrandBlueSoft
import family.hardy.home.ui.theme.Ink
import family.hardy.home.ui.theme.MutedInk
import family.hardy.home.ui.theme.OutlineSoft
import family.hardy.home.ui.theme.Success
import family.hardy.home.ui.theme.Warning
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import family.hardy.home.data.HouseholdRepository
import family.hardy.home.model.*
import kotlinx.coroutines.launch

@Composable
internal fun ColumnScope.PlaneScreen(
    state: HouseholdUiState, repo: HouseholdRepository, openInfo: () -> Unit, openDetails: () -> Unit,
    chat: @Composable ((@Composable () -> Unit)?, (@Composable () -> Unit)?) -> Unit,
) {
    val planes=state.planes ?: return
    val current=state.selectedConversationId
    val selected=state.conversations.find { it.id==current }
    val projects=state.conversations.filter { it.id.startsWith("conv-") && !it.id.startsWith("conv-plane-") }
    val side=current==planes.tasks || current==planes.privateChat
    var returnTo by rememberSaveable(state.currentProfile.id){ mutableStateOf(planes.main) }
    var railOpen by rememberSaveable(state.currentProfile.id) { mutableStateOf(false) }
    var projectsOpen by rememberSaveable(state.currentProfile.id) { mutableStateOf(false) }
    var edit by rememberSaveable(state.currentProfile.id) { mutableStateOf(false) }
    fun togglePinEditing() {
        edit = !edit
        if (edit) {
            railOpen = true
            projectsOpen = true
        }
    }
    var newProject by rememberSaveable{ mutableStateOf(false) }
    var alerts by rememberSaveable{ mutableStateOf(false) }
    var confirmStop by remember(state.currentProfile.id,state.serverUrl) { mutableStateOf<Pair<String,List<String>>?>(null) }
    confirmStop?.let { (snapshot,labels) ->
        AlertDialog(onDismissRequest = { confirmStop = null },title = { Text("Stop Jarvis?") },
            text = { Text("Stop current work and cancel the queued messages shown here?\n\n" + labels.joinToString("\n")) },
            confirmButton = { TextButton(onClick = { confirmStop = null; repo.stopJarvis(snapshot) }) { Text("Stop Jarvis") } },
            dismissButton = { TextButton(onClick = { confirmStop = null }) { Text("Keep working") } })
    }
    fun closeView(){repo.selectConversation(if(side && state.conversations.any { it.id==returnTo })returnTo else planes.main)}
    fun choose(id:String){
        if((id==planes.tasks || id==planes.privateChat) && !side)returnTo=current
        if(side && id==current)closeView() else repo.selectConversation(id)
        edit=false
    }
    fun chooseFromRail(id: String) {
        choose(id)
        railOpen = false
    }
    BackHandler(enabled = !newProject && !alerts && (railOpen || projectsOpen || current != planes.main)) {
        if (railOpen || projectsOpen) {
            edit = false
            railOpen = false
            projectsOpen = false
        } else closeView()
    }
    val positions=remember{ mutableStateMapOf<String,Rect>() }
    var dock by remember{mutableStateOf(Rect.Zero)}
    var shelf by remember{mutableStateOf(Rect.Zero)}
    var overDock by remember{mutableStateOf(false)}
    val drop:(String,Offset)->Unit={id,location->
        if(railOpen && dock.contains(location)){
            val rest=planes.pins.filter { it!=id }
            val before=rest.indexOfFirst { (positions[it]?.center?.y ?: Float.MAX_VALUE)>location.y }
            repo.changeProject(id,"pin",(if(before<0)rest.size else before).coerceAtMost(2))
        }else if(projectsOpen && shelf.contains(location)&&id in planes.pins)repo.changeProject(id,"unpin")
        overDock=false
    }
    val colors = MaterialTheme.colorScheme
    Surface(color = colors.surface) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp).heightIn(min = 62.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(38.dp).background(BrandBlue, RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_jarvis_wave), null, tint = Color.White, modifier = Modifier.size(24.dp))
            }
            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                Text("Jarvis", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                if (HouseholdCapability.ViewHouseholdStatus in state.capabilities) {
                    val activity = state.jarvisActivity
                    val dot = when (activity) {
                        JarvisActivity.Working -> Success
                        JarvisActivity.Recovering, JarvisActivity.Queued -> Warning
                        else -> MutedInk
                    }
                    val label = if (activity in setOf(JarvisActivity.Working, JarvisActivity.Queued))
                        state.workLabels.joinToString(" • ").ifBlank { activity.label } else activity.label
                    if (state.stopSnapshot != null && activity in setOf(JarvisActivity.Working,JarvisActivity.Queued,JarvisActivity.Recovering)) {
                        TextButton(onClick = { confirmStop = state.stopSnapshot to state.workLabels }) { Text("Stop Jarvis") }
                    }
                    Row(Modifier.clearAndSetSemantics { contentDescription = label; liveRegion = LiveRegionMode.Polite },
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Box(Modifier.size(7.dp).background(dot, CircleShape))
                        Text(label.removePrefix("Jarvis ").replaceFirstChar { it.uppercase() }, maxLines = 2,
                            style = MaterialTheme.typography.labelMedium, color = MutedInk)
                    }
                }
            }
            IconButton(onClick = { alerts = true }) { Icon(painterResource(R.drawable.ic_jarvis_alerts), "Alerts", tint = MutedInk) }
            IconButton(onClick = openInfo) { Icon(painterResource(R.drawable.ic_jarvis_info), "Info", tint = MutedInk) }
            NavigationToggle(railOpen, R.drawable.ic_jarvis_sidebar, "Tasks and Private") {
                railOpen = !railOpen
                if (!railOpen) { edit = false; overDock = false }
            }
        }
    }
    HorizontalDivider(color = OutlineSoft)
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(selected?.title ?: "Main", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (selected != null && !selected.isShared && current != planes.privateChat)
                Text("Private", style = MaterialTheme.typography.labelSmall, color = MutedInk)
        }
        if (current != planes.main) TextButton(onClick = ::closeView) { Text(if (side) "Close" else "Back to Main") }
        TextButton(onClick = openDetails) { Text("Details") }
    }
    HorizontalDivider(color = OutlineSoft)
    val rail: @Composable () -> Unit = {
        val railWidth = if (LocalDensity.current.fontScale > 1.25f) 88.dp else 70.dp
        Column(Modifier.width(railWidth).fillMaxHeight().background(colors.surfaceVariant)
            .verticalScroll(rememberScrollState()).padding(start = 5.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            PlaneTab("Tasks", R.drawable.ic_jarvis_tasks, current == planes.tasks) { chooseFromRail(planes.tasks) }
            PlaneTab("Private", R.drawable.ic_jarvis_chat, current == planes.privateChat) { chooseFromRail(planes.privateChat) }
            HorizontalDivider(Modifier.padding(end = 6.dp), color = OutlineSoft)
            Column(Modifier.fillMaxWidth().background(if (overDock) BrandBlueSoft else Color.Transparent)
                .onGloballyPositioned { dock = it.boundsInRoot() },
                verticalArrangement = Arrangement.spacedBy(2.dp)) {
                planes.pins.forEach { id -> projects.find { it.id == id }?.let { project ->
                    ProjectChip(project.title, id, Modifier.fillMaxWidth(), current == id, { positions[id] = it },
                        { pos -> overDock = railOpen && dock.contains(pos) }, drop, { overDock = false }, compact = true) {
                        if (edit) repo.changeProject(id, "unpin") else chooseFromRail(id)
                    }
                } }
                if (planes.pins.size < 3) TextButton(onClick = ::togglePinEditing, modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(horizontal = 2.dp)) {
                    Text("+ Pin", style = MaterialTheme.typography.labelMedium, color = MutedInk)
                }
            }
        }
    }
    Box(Modifier.weight(1f).fillMaxWidth()) {
        chat(if (railOpen) rail else null) {
            NavigationToggle(projectsOpen, R.drawable.ic_jarvis_folder, "Projects") {
                projectsOpen = !projectsOpen
                if (!projectsOpen) { edit = false; overDock = false }
            }
        }
    }
    if (projectsOpen) {
        HorizontalDivider(color = OutlineSoft)
        Column(Modifier.fillMaxWidth().background(colors.surface).onGloballyPositioned { shelf = it.boundsInRoot() }
            .padding(start = 12.dp, end = 12.dp, bottom = 6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Projects", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                TextButton(onClick = ::togglePinEditing) { Text(if (edit) "Done" else "Edit pins", color = MutedInk) }
                TextButton(onClick = { newProject = true }) { Text("+ New") }
            }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                projects.filter { it.id !in planes.pins }.sortedByDescending { planes.used[it.id] ?: it.updatedAtMs }.forEach { project -> key(project.id) {
                    ProjectChip(project.title, project.id, Modifier.widthIn(max = 170.dp), current == project.id, {},
                        { pos -> overDock = railOpen && dock.contains(pos) }, drop, { overDock = false }) {
                        if (edit) repo.changeProject(project.id, "pin") else {
                            choose(project.id)
                            projectsOpen = false
                        }
                    }
                } }
            }
            if (edit && selected != null && selected in projects && selected.ownerProfileId == state.currentProfile.id && selected.isShared)
                TextButton(onClick = { repo.changeProject(current, "private") }) { Text("Make project private") }
        }
    }
    if (newProject) NewProject(state, repo) { created ->
        newProject = false
        if (created) { projectsOpen = false; edit = false }
    }
    var recent by remember(state.currentProfile.id,alerts){mutableStateOf<List<PlaneAlert>?>(null)}
    var alertsError by remember(state.currentProfile.id,alerts){mutableStateOf(false)}
    LaunchedEffect(alerts,state.currentProfile.id){
        if(alerts)try{recent=repo.recentPlaneAlerts()}catch(e:kotlinx.coroutines.CancellationException){throw e}catch(e:Exception){alertsError=true}
    }
    if(alerts)AlertDialog(onDismissRequest={alerts=false},title={Text("Alerts")},text={Column(Modifier.verticalScroll(rememberScrollState())){
        if(alertsError)Text("Scheduled alerts are unavailable.")
        else if(recent==null)Text("Loading alerts…")
        else if(recent.isNullOrEmpty() && state.deliveryNotices.isEmpty())Text("No recent alerts.")
        recent.orEmpty().forEach{n->TextButton(onClick={alerts=false;choose(n.conversationId)}){Column{Text(n.title);Text(n.preview)}}}
        state.deliveryNotices.takeLast(25).reversed().forEach{n->TextButton(onClick={alerts=false;choose(n.conversationId)}){Text(n.title)}}
    }},confirmButton={TextButton(onClick={alerts=false}){Text("Close")}})
}

@Composable
private fun NavigationToggle(open: Boolean, icon: Int, label: String, toggle: () -> Unit) {
    IconToggleButton(checked = open, onCheckedChange = { toggle() }, modifier = Modifier.size(48.dp),
        colors = IconButtonDefaults.iconToggleButtonColors(contentColor = MutedInk, checkedContentColor = BrandBlue)) {
        Icon(painterResource(icon), if (open) "Hide $label" else "Show $label", modifier = Modifier.size(22.dp))
    }
}

@Composable
private fun PlaneTab(label: String, icon: Int, active: Boolean, onClick: () -> Unit) {
    Surface(selected = active, onClick = onClick, modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(topStart = 12.dp, bottomStart = 12.dp),
        border = BorderStroke(1.dp, if (active) BrandBlue else OutlineSoft),
        color = if (active) BrandBlueSoft else MaterialTheme.colorScheme.surface) {
        Column(Modifier.heightIn(min = 60.dp).padding(vertical = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically)) {
            Icon(painterResource(icon), null, modifier = Modifier.size(20.dp), tint = BrandBlue)
            Text(label, style = MaterialTheme.typography.labelMedium, color = if (active) BrandBlue else Ink,
                fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun NewProject(state:HouseholdUiState,repo:HouseholdRepository,close:(Boolean)->Unit){
    val scope=rememberCoroutineScope()
    var title by rememberSaveable{mutableStateOf("")}
    var privateProject by rememberSaveable{mutableStateOf(false)}
    var saving by remember{mutableStateOf(false)}
    var error by remember{mutableStateOf<String?>(null)}
    AlertDialog(onDismissRequest={if(!saving)close(false)},title={Text("New project")},text={Column{
        OutlinedTextField(title,{title=it},label={Text("Project name")},singleLine=true)
        Row(verticalAlignment=Alignment.CenterVertically){Checkbox(privateProject,{privateProject=it});Text("Private project")}
        error?.let{Text(it)}
    }},confirmButton={TextButton(enabled=!saving && title.trim().length in 1..120,onClick={
        saving=true;scope.launch{error=repo.createNamedConversation(title.trim(),if(privateProject || HouseholdCapability.ViewHouseholdStatus !in state.capabilities)"private" else "household",null);saving=false;if(error==null)close(true)}
    }){Text("Create")}},dismissButton={TextButton(onClick={close(false)},enabled=!saving){Text("Cancel")}})
}

@Composable
private fun ProjectChip(title:String,id:String,modifier:Modifier,selected:Boolean,bounds:(Rect)->Unit,
                        move:(Offset)->Unit,drop:(String,Offset)->Unit,cancel:()->Unit,compact:Boolean=false,click:()->Unit){
    var rect by remember{mutableStateOf(Rect.Zero)}
    val onMove by rememberUpdatedState(move)
    val onDrop by rememberUpdatedState(drop)
    val onCancel by rememberUpdatedState(cancel)
    val drag=Modifier.onGloballyPositioned{rect=it.boundsInRoot();bounds(rect)}.pointerInput(id){
        var where=Offset.Zero
        detectDragGesturesAfterLongPress(onDragStart={where=rect.topLeft+it},
            onDragEnd={onDrop(id,where)},onDragCancel={onCancel()}){change,delta->change.consume();where+=delta;onMove(where)}
    }
    val shape = if (compact) RoundedCornerShape(topStart = 10.dp, bottomStart = 10.dp) else RoundedCornerShape(12.dp)
    Surface(selected = selected, onClick = click, modifier = modifier.then(drag), shape = shape,
        border = BorderStroke(1.dp, if (selected) BrandBlue else OutlineSoft),
        color = if (selected) BrandBlueSoft else MaterialTheme.colorScheme.surface) {
        Box(Modifier.heightIn(min = if (compact) 46.dp else 36.dp)
            .padding(horizontal = if (compact) 3.dp else 12.dp, vertical = 3.dp), contentAlignment = Alignment.Center) {
            Text(title, maxLines = 2, textAlign = TextAlign.Center, overflow = TextOverflow.Ellipsis,
                style = if (compact) MaterialTheme.typography.labelMedium else MaterialTheme.typography.labelLarge,
                color = if (selected) BrandBlue else Ink)
        }
    }
}
