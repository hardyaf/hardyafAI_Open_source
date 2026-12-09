package family.hardy.home

import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import family.hardy.home.data.NetworkHouseholdRepository
import family.hardy.home.data.DeviceIdentityStore
import family.hardy.home.data.JournalDictation
import family.hardy.home.data.DictationTarget
import family.hardy.home.model.ConnectionMode
import family.hardy.home.model.DictationPhase
import family.hardy.home.model.InteractionMode
import family.hardy.home.model.TASKS_TAG
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import org.junit.runners.MethodSorters
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Actual production Activity/ViewModel/repository against an isolated signed synthetic API. */
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class ClientParityTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private val service get() = requireNotNull(InstrumentationRegistry.getArguments().getString("serviceUrl"))
    private fun closeSoftKeyboard() {
        ui.activity.runOnUiThread {
            (ui.activity.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager)
                .hideSoftInputFromWindow(ui.activity.window.decorView.windowToken, 0)
        }
        ui.waitForIdle()
    }
    private fun snapshot(): JSONObject = JSONObject(URL("$service/qa/status").readText())
    private fun control(value: JSONObject) {
        val connection = URL("$service/qa/control").openConnection() as HttpURLConnection
        connection.requestMethod = "POST"; connection.doOutput = true; connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(value.toString().toByteArray()) }; check(connection.responseCode == 200); connection.disconnect()
    }
    @Before fun enrollSyntheticDeviceIfNeeded() {
        ui.waitForIdle()
        if (!DeviceIdentityStore(InstrumentationRegistry.getInstrumentation().targetContext).isEnrolled) {
            ui.waitUntil(15_000) { ui.onAllNodesWithText("Household service address").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            ui.onNodeWithText("Household service address").performTextReplacement(service)
            ui.onNodeWithText("One-time enrollment code").performTextInput("SYNTHETIC-OWNER")
            closeSoftKeyboard(); ui.onNodeWithText("Enroll this device").performClick()
        }
        ui.waitUntil(25_000) { ui.onAllNodesWithTag("context-selector").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
    }
    private fun send(text: String) {
        ui.onNode(hasSetTextAction()).performTextReplacement(text); closeSoftKeyboard()
        ui.onNodeWithText("Send", useUnmergedTree = false).performClick()
        ui.waitUntil(15_000) { snapshot().getJSONArray("posts").let { rows -> (0 until rows.length()).any { rows.getJSONObject(it).getString("text") == text } } }
        ui.waitUntil(15_000) { val config=ui.onNode(hasSetTextAction()).fetchSemanticsNode().config; !config.contains(androidx.compose.ui.semantics.SemanticsProperties.Disabled) && config[androidx.compose.ui.semantics.SemanticsProperties.EditableText].text.isEmpty() }
    }
    @Test fun a_reasoningMenuReachesRequestsAndSurvivesActivityRecreation() {
        ui.onNodeWithTag("context-selector").assertTextContains("Reasoning: Fast")
        val initialText = "Synthetic default reasoning"
        send(initialText)
        val initialPosts = snapshot().getJSONArray("posts")
        val initialPost = (0 until initialPosts.length()).map { initialPosts.getJSONObject(it) }.last { it.getString("text") == initialText }
        assertEquals("fast", initialPost.getString("contextMode"))
        listOf("fast" to "Fast", "middle" to "Middle", "high" to "High").forEach { (wire,label) ->
            ui.onNodeWithTag("context-selector").performClick();ui.onNodeWithTag("select-context:$wire").performClick()
            ui.onNodeWithTag("context-selector").assertTextContains("Reasoning: $label")
            ui.activityRule.scenario.recreate()
            ui.waitUntil(15_000) { ui.onAllNodesWithText("Reasoning: $label").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            val text = "Synthetic reasoning $wire";send(text)
            val posts=snapshot().getJSONArray("posts");val post=(0 until posts.length()).map { posts.getJSONObject(it) }.last { it.getString("text") == text }
            assertEquals(wire,post.getString("contextMode"));assertEquals("conversation",post.getString("mode"))
        }
    }
    @Test fun b_privateAndHouseholdDraftsAndPhotosRemainSeparateAfterRepositoryRestart() = runBlocking<Unit> {
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        var repo=NetworkHouseholdRepository(context)
        suspend fun ready(id:String)=withTimeout(20_000){repo.state.first{it.connectionMode==ConnectionMode.Connected&&it.selectedConversationId==id}}
        try {
            withTimeout(20_000){repo.state.first{it.connectionMode==ConnectionMode.Connected}}
            repo.selectConversation("qa-one");ready("qa-one");repo.setDraft("Synthetic private draft")
            val image=File(context.cacheDir,"parity-photo.jpg");Bitmap.createBitmap(12,12,Bitmap.Config.ARGB_8888).apply{eraseColor(android.graphics.Color.BLUE);image.outputStream().use{compress(Bitmap.CompressFormat.JPEG,90,it)};recycle()}
            repo.addAttachment(Uri.fromFile(image),"image/jpeg");val first=withTimeout(10_000){repo.state.first{it.attachments.size==1}}.attachments.single().id
            repo.selectConversation("qa-two");val shared=ready("qa-two");assertEquals("",shared.draft);assertTrue(shared.attachments.isEmpty());repo.setDraft("Synthetic household draft")
            repo.selectConversation("qa-one");val private=ready("qa-one");assertEquals("Synthetic private draft",private.draft);assertEquals(first,private.attachments.single().id)
            repo.close();repo=NetworkHouseholdRepository(context);val restored=ready("qa-one");assertEquals("Synthetic private draft",restored.draft);assertEquals(first,restored.attachments.single().id)
            repo.selectConversation("qa-two");val restoredShared=ready("qa-two");assertEquals("Synthetic household draft",restoredShared.draft);assertTrue(restoredShared.attachments.isEmpty())
            repo.forgetDevice()
            assertTrue(repo.state.value.attachments.isEmpty())
            assertEquals("fast", repo.state.value.contextMode.wire)
            image.delete()
        } finally {repo.close()}
    }
    @Test fun c_foldersSearchMoveDeleteCreationAndFitbitWorkThroughTheDrawer() {
        ui.onNodeWithContentDescription("Open navigation").performClick()
        ui.onNodeWithText("Find a conversation").performScrollTo().performTextInput("Synthetic private");closeSoftKeyboard()
        ui.onNodeWithTag("chat-row:qa-one").assertExists();ui.onAllNodesWithTag("chat-row:qa-two").assertCountEquals(0)
        ui.onNodeWithText("Find a conversation").performTextClearance();closeSoftKeyboard()
        ui.onNodeWithTag("conversation-create-menu").performScrollTo().performClick()
        ui.onNodeWithText("New folder").performClick();ui.onNodeWithText("Folder name").performTextInput("Synthetic folder");closeSoftKeyboard();ui.onNodeWithText("Save").performClick()
        ui.waitUntil(15_000){snapshot().getJSONArray("folders").length()==1}
        val folder=snapshot().getJSONArray("folders").getJSONObject(0).getString("id")
        ui.onNodeWithTag("chat-actions:qa-one").performScrollTo().performClick();ui.onNodeWithText("Move").performClick();ui.onNodeWithTag("folder-choice:$folder").performClick();ui.onNodeWithText("Save").performClick()
        ui.waitUntil(15_000){snapshot().getJSONArray("chats").let{rows->(0 until rows.length()).map{rows.getJSONObject(it)}.first{it.getString("id")=="qa-one"}.optString("folderId")==folder}}
        ui.onNodeWithTag("folder-actions:$folder").performScrollTo().performClick();ui.onNodeWithText("Rename folder").performClick();ui.onNodeWithText("Folder name").performTextReplacement("Renamed synthetic folder");closeSoftKeyboard();ui.onNodeWithText("Save").performClick()
        ui.waitUntil(15_000){snapshot().getJSONArray("folders").getJSONObject(0).getString("name")=="Renamed synthetic folder"}
        ui.waitUntil(15_000) {
            ui.onAllNodesWithText("Folder name").fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty() &&
                ui.onAllNodesWithText("Renamed synthetic folder").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
        ui.onNodeWithTag("folder-actions:$folder").performScrollTo().performClick();ui.onNodeWithText("Delete folder").performClick();ui.onNodeWithText("Delete",substring=false).performClick()
        ui.waitUntil(15_000){snapshot().getJSONArray("folders").length()==0}
        ui.waitUntil(15_000){ui.onAllNodesWithTag("folder-actions:$folder").fetchSemanticsNodes().isEmpty()}
        ui.onNodeWithTag("chat-actions:qa-one").performScrollTo().performClick();ui.onNodeWithText("Delete conversation").performClick();ui.onNodeWithText("Delete",substring=false).performClick()
        ui.waitUntil(15_000){snapshot().getJSONArray("chats").let{rows->(0 until rows.length()).map{rows.getJSONObject(it)}.first{it.getString("id")=="qa-one"}.optBoolean("deleted")}}
        ui.onNodeWithText("Sync my Fitbit").performScrollTo().performClick();ui.waitUntil(10_000){snapshot().getJSONObject("fitbit").getString("phase")=="running"}
        ui.onNodeWithText("Stop session").performScrollTo().performClick();ui.waitUntil(10_000){snapshot().getJSONObject("fitbit").getString("phase")=="idle"}
        ui.onNodeWithTag("conversation-create-menu").performScrollTo().performClick()
        ui.onNodeWithText("New chat").performClick()
        ui.onNodeWithTag("new-chat-household").assertIsSelected()
        ui.onNodeWithText("Conversation name").performTextInput("Synthetic new shared")
        closeSoftKeyboard()
        ui.onNodeWithText("Default", substring = false).performClick()
        ui.onNodeWithText("Synthetic flavor").performClick()
        ui.onNodeWithText("Create", substring = false).performClick()
        ui.waitUntil(15_000){snapshot().getJSONArray("creations").length()>0}
        val created=snapshot().getJSONArray("creations").let{it.getJSONObject(it.length()-1)};assertEquals("household",created.getString("audience"));assertEquals("fixture-preset",created.getString("presetId"));assertEquals("Synthetic new shared",created.getString("title"))
    }
    @Test fun d_sharedDiagnosisIsHiddenAndMarkdownUsesTheRealHistoryPath() {
        ui.onNodeWithContentDescription("Open navigation").performClick();ui.onNodeWithText("Find a conversation").performScrollTo().performTextClearance();closeSoftKeyboard();ui.onNodeWithTag("chat-row:qa-two").performScrollTo().performClick()
        ui.onNodeWithTag("mode-selector").performClick()
        ui.onAllNodesWithTag("select-mode:diagnostic").assertCountEquals(0)
        ui.onAllNodesWithTag("select-mode:brain_dump").assertCountEquals(0)
        ui.onNodeWithTag("select-mode:conversation").performClick()
        val id="qa-two"
        control(JSONObject().put("assistant",JSONObject().put("conversationId",id).put("text","# Synthetic reply\n**Ready** [Calendar](https://calendar.google.com)\n\n| Name | Time |\n| --- | --- |\n| Practice | 9:00 |\n\n```python\nprint('fixture')\n```")))
        ui.waitUntil(15_000){ui.onAllNodesWithText("Synthetic reply").fetchSemanticsNodes().isNotEmpty()}
        ui.onNodeWithText("Practice").assertExists();ui.onNodeWithText("print('fixture')").assertExists();assertEquals(0,snapshot().getInt("invalidSignatures"))
    }
    @Test fun e_nativeRecordingSurvivesControllerRestartAndUsesTheSameSignedTranscriber() = runBlocking<Unit> {
        val instrumentation=InstrumentationRegistry.getInstrumentation();val context=instrumentation.targetContext
        instrumentation.uiAutomation.executeShellCommand("pm grant family.hardy.home android.permission.RECORD_AUDIO").close()
        val repo=NetworkHouseholdRepository(context);val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
        try {
            withTimeout(20_000){repo.state.first{it.connectionMode==ConnectionMode.Connected}}
            repo.selectConversation("qa-two");withTimeout(10_000){repo.state.first{it.selectedConversationId=="qa-two"}}
            fun controller()=JournalDictation(context,scope,{DictationTarget("alex","qa-two")},{repo.transcribeDictation(it)},{target,text->repo.appendDictation(target,text)})
            val first=controller();ui.runOnUiThread{first.toggle()};assertEquals(DictationPhase.Recording,first.state.value.phase)
            Thread.sleep(1400);ui.runOnUiThread{first.leaveForeground();first.close()};assertEquals(DictationPhase.Saved,first.state.value.phase)
            val restored=controller();assertEquals(DictationPhase.Saved,restored.state.value.phase);ui.runOnUiThread{restored.toggle()}
            withTimeout(20_000){repo.state.first{it.draft.contains("Synthetic dictation transcript")}}
            val calls=snapshot().getJSONArray("voiceCalls");assertTrue(calls.length()>0);assertEquals("audio/mp4",calls.getJSONObject(calls.length()-1).getString("mime"));restored.close()
        } finally {repo.close();scope.cancel()}
    }

    @Test fun f_historyFailureKeepsNavigationAndOtherConversationsAvailable() {
        control(JSONObject().put("historyFailure","qa-two"))
        ui.onNodeWithContentDescription("Open navigation").performClick()
        ui.onNodeWithText("Find a conversation").performScrollTo().performTextClearance();closeSoftKeyboard()
        ui.onNodeWithTag("chat-row:qa-two").performScrollTo().performClick()
        ui.waitUntil(15_000){ui.onAllNodesWithText("Could not load this conversation.",substring=true).fetchSemanticsNodes().isNotEmpty()}
        ui.onNodeWithContentDescription("Open navigation").performClick()
        ui.onNodeWithTag("conversation-create-menu").performScrollTo().assertExists()
        ui.onNodeWithTag("chat-row:qa-two").performScrollTo().assertExists()
        ui.onNodeWithText("Synthetic new shared",substring=false).performScrollTo().performClick()
        ui.waitUntil(15_000){ui.onAllNodesWithTag("context-selector").fetchSemanticsNodes().isNotEmpty()}
        ui.onNodeWithTag("context-selector").assertExists()
        control(JSONObject().put("historyFailure",JSONObject.NULL))
    }

    @Test fun g_tasksStaysSeparateAndReusesOnePrivateConversation() {
        fun conversations() = snapshot().getJSONArray("chats").let { rows ->
            (0 until rows.length()).map(rows::getJSONObject)
        }
        fun tasks() = conversations().filter { row ->
            val tags = row.optJSONArray("tags")
            tags != null && (0 until tags.length()).any { tags.optString(it) == "hardy-home-tasks" }
        }
        fun openDrawer() = ui.onNodeWithContentDescription("Open navigation").performClick()
        fun openTasks() = ui.onNodeWithTag("tasks-row").performScrollTo().performClick()
        fun postFor(text: String) = snapshot().getJSONArray("posts").let { rows ->
            (0 until rows.length()).map(rows::getJSONObject).single { it.getString("text") == text }
        }

        openDrawer()
        ui.onNodeWithTag("tasks-row").assertExists()
        ui.onNodeWithText("Find a conversation").assertExists()
        listOf("Conversation", "Rolodex", "Knowledge", "Receipts", "New receipt", "Household finances",
            "Connections", "New chat", "New folder", "Household status").forEach { label ->
            ui.onAllNodesWithText(label).assertCountEquals(0)
        }
        ui.onNodeWithTag("conversation-create-menu").performClick()
        ui.onNodeWithText("New chat").performClick()
        ui.onNodeWithTag("new-chat-household").assertIsSelected()
        ui.onNodeWithTag("new-chat-only-me").performClick().assertIsSelected()
        ui.onNodeWithText("Conversation name").performTextInput("Tasks")
        closeSoftKeyboard()
        ui.onNodeWithText("Create", substring = false).performClick()
        ui.waitUntil(15_000) { conversations().any { it.getString("title") == "Tasks" } }
        ui.waitUntil(15_000) { ui.onAllNodesWithTag("tasks-row").fetchSemanticsNodes().isEmpty() }
        val ordinary = conversations().single { it.getString("title") == "Tasks" }.getString("id")
        assertEquals("private", conversations().single { it.getString("id") == ordinary }.getString("audience"))
        val before = snapshot().getJSONArray("creations").length()

        openDrawer()
        openTasks()
        ui.waitUntil(15_000) { tasks().size == 1 }
        ui.waitUntil(15_000) { ui.onAllNodesWithTag("tasks-row").fetchSemanticsNodes().isEmpty() }
        val bucket = tasks().single()
        val bucketId = bucket.getString("id")
        assertNotEquals(ordinary, bucketId)
        assertEquals("household", bucket.getString("audience"))
        assertEquals("Tasks", bucket.getString("title"))
        send("Synthetic task one")
        assertEquals(bucketId, postFor("Synthetic task one").getString("conversationId"))
        assertEquals("conversation", postFor("Synthetic task one").getString("mode"))

        openDrawer()
        ui.onAllNodesWithTag("chat-row:$bucketId").assertCountEquals(0)
        ui.onNodeWithTag("chat-row:$ordinary").performScrollTo().performClick()
        ui.activityRule.scenario.recreate()
        ui.waitUntil(15_000) { ui.onAllNodesWithTag("context-selector").fetchSemanticsNodes().isNotEmpty() }
        openDrawer()
        openTasks()
        ui.waitUntil(15_000) { ui.onAllNodesWithText("Synthetic task one").fetchSemanticsNodes().isNotEmpty() }
        send("Synthetic task two")
        assertEquals(bucketId, postFor("Synthetic task two").getString("conversationId"))
        assertEquals(before + 1, snapshot().getJSONArray("creations").length())

        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val image = File(context.cacheDir, "synthetic-task-photo.jpg")
        val repo = NetworkHouseholdRepository(context)
        try {
            runBlocking {
                withTimeout(15_000) { repo.state.first { it.connectionMode == ConnectionMode.Connected } }
                repo.openTasks()
                withTimeout(15_000) { repo.state.first { it.selectedConversationId == bucketId } }
                repo.setMode(InteractionMode.BrainDump)
                assertEquals(InteractionMode.Conversation, repo.state.value.interactionMode)
                repo.setMode(InteractionMode.Diagnostic)
                assertEquals(InteractionMode.Conversation, repo.state.value.interactionMode)
                Bitmap.createBitmap(12, 12, Bitmap.Config.ARGB_8888).apply {
                    eraseColor(android.graphics.Color.BLUE)
                    image.outputStream().use { compress(Bitmap.CompressFormat.JPEG, 90, it) }
                    recycle()
                }
                repo.addAttachment(Uri.fromFile(image), "image/jpeg")
                withTimeout(15_000) { repo.state.first { it.attachments.size == 1 } }
                repo.setDraft("Synthetic task photo")
                repo.sendDraft()
                withTimeout(15_000) { repo.state.first { !it.sending && it.attachments.isEmpty() } }

                assertNull(repo.createNamedConversation("Synthetic historical private tasks", "private", null))
                val historicalBucketId = repo.state.value.selectedConversationId
                assertNotEquals(bucketId, historicalBucketId)
                assertNull(repo.updateConversationMetadata(historicalBucketId, "Historical private tasks", listOf(TASKS_TAG)))
                repo.selectConversation(bucketId)
                withTimeout(15_000) { repo.state.first { it.selectedConversationId == bucketId } }
                val creationsBeforeReopen = snapshot().getJSONArray("creations").length()
                repo.openTasks()
                withTimeout(15_000) { repo.state.first { it.selectedConversationId == historicalBucketId } }
                assertEquals(creationsBeforeReopen, snapshot().getJSONArray("creations").length())
                repo.setMode(InteractionMode.BrainDump)
                assertEquals(InteractionMode.BrainDump, repo.state.value.interactionMode)
                repo.addAttachment(Uri.fromFile(image), "image/jpeg")
                withTimeout(15_000) { repo.state.first { it.attachments.size == 1 } }
                repo.setDraft("Synthetic private task photo")
                repo.sendDraft()
                withTimeout(15_000) { repo.state.first { !it.sending && it.attachments.isEmpty() } }
                val privatePost = postFor("Synthetic private task photo")
                assertEquals(historicalBucketId, privatePost.getString("conversationId"))
                assertEquals("brain_dump", privatePost.getString("mode"))
                assertEquals(1, privatePost.getJSONArray("artifactIds").length())
                val privateUploads = snapshot().getJSONArray("uploads")
                assertTrue((0 until privateUploads.length()).map(privateUploads::getJSONObject).any {
                    it.getString("conversationId") == historicalBucketId && it.getString("audience") == "private"
                })
            }
            val photoPost = postFor("Synthetic task photo")
            assertEquals(bucketId, photoPost.getString("conversationId"))
            assertEquals(1, photoPost.getJSONArray("artifactIds").length())
            val uploads = snapshot().getJSONArray("uploads")
            assertTrue((0 until uploads.length()).map(uploads::getJSONObject).any {
                it.getString("conversationId") == bucketId && it.getString("audience") == "household"
            })
            assertEquals(0, snapshot().getInt("invalidSignatures"))
        } finally {
            repo.close()
            image.delete()
        }

        openDrawer()
        ui.waitForIdle()
        val screenshot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        if (screenshot != null) {
            File(context.filesDir, "synthetic-tasks-drawer.png").outputStream().use {
                screenshot.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            screenshot.recycle()
        }
    }
}
