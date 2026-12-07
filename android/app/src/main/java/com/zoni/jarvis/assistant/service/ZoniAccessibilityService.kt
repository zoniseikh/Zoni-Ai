package com.zoni.jarvis.assistant.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.zoni.jarvis.assistant.data.GeminiRepository
import com.zoni.jarvis.assistant.data.GeminiResult
import com.zoni.jarvis.assistant.data.ZoniPreferences
import com.zoni.jarvis.assistant.screen.ScreenCaptureManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class AccessibilityActionOutcome(
    val success: Boolean,
    val verified: Boolean,
    val actionType: String,
    val activePackage: String = "",
    val message: String,
    val failureReason: String? = null,
    val data: JSONObject? = null,
    val target: String = "",
    val executionStatus: String = if (success) "executed" else (failureReason ?: "failed")
) {
    fun toJson(): String {
        val obj = JSONObject()
            .put("success", success)
            .put("verified", verified)
            .put("actionType", actionType)
            .put("target", target)
            .put("activePackage", activePackage)
            .put("executionStatus", executionStatus)
            .put("status", executionStatus)
            .put("message", message)
        if (!failureReason.isNullOrBlank()) {
            obj.put("failureReason", failureReason)
        }
        if (data != null) {
            obj.put("data", data)
        }
        return obj.toString()
    }
}

/**
 * Genuine, security-hardened Android AccessibilityService for Zoni AI.
 *
 * Strictly executes ONLY explicitly user-requested actions:
 * - Semantic AccessibilityNodeInfo tapping (with bounded node-rect gesture fallback only when node exists)
 * - Swipe up / Swipe down via GestureDescription and container scrolling via ACTION_SCROLL_*
 * - Global Back / Home navigation
 * - Reading visible non-password screen labels (redacting OTPs/secrets)
 * - Identifying editable non-password text fields & verified text entry
 * - Multi-step verified app workflows (validates current app, target node, and safety before every step)
 *
 * Strictly NEVER:
 * - Reads, taps, or modifies password fields
 * - Captures OTPs, PINs, CVVs, or auth secrets
 * - Interacts with banking, UPI, payment, or password-manager screens
 * - Performs hidden background screen scraping
 */
class ZoniAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Track only lightweight foreground package & event timestamps; NEVER scrape screen content in background.
        if (event == null) return
        val now = System.currentTimeMillis()
        val pkg = event.packageName?.toString()
        if (!pkg.isNullOrBlank()) {
            lastForegroundPackage = pkg
        }
        lastEventTimestampMs = now
        lastEventType = event.eventType
        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> lastWindowStateChangeMs = now
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> lastWindowContentChangeMs = now
        }
    }

    private val volumeButtonGestureDetector = VolumeButtonGestureDetector()

    override fun onKeyEvent(event: KeyEvent?): Boolean {
        event ?: return super.onKeyEvent(event)
        val keyCode = event.keyCode
        if (keyCode != KeyEvent.KEYCODE_VOLUME_UP && keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) {
            return super.onKeyEvent(event)
        }
        val prefs = ZoniPreferences(applicationContext)
        val enabled = prefs.isVolumeButtonGestureEnabledSync()
        if (!enabled) {
            return super.onKeyEvent(event)
        }
        val gestureType = VolumeButtonGestureType.fromString(prefs.getVolumeButtonGestureTypeSync())
        val triggered = volumeButtonGestureDetector.onKeyEvent(
            keyCode = keyCode,
            action = event.action,
            repeatCount = event.repeatCount,
            nowMs = System.currentTimeMillis(),
            enabled = true,
            gestureType = gestureType
        )
        if (triggered) {
            // Silently activate Background Command Mode inside ZoniForegroundService
            // WITHOUT launching MainActivity or full dashboard UI.
            ZoniForegroundService.activateBackgroundCommandModeFromGesture(
                context = applicationContext,
                sourceLabel = "volume_button_${gestureType.wireName}"
            )
            return true
        }
        return super.onKeyEvent(event)
    }

    override fun onInterrupt() {
        // Required override; no-op.
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    fun getActivePackageName(): String {
        val rootPkg = try {
            rootInActiveWindow?.packageName?.toString()
        } catch (_: Exception) {
            null
        }
        return rootPkg?.takeIf { it.isNotBlank() } ?: lastForegroundPackage
    }

    private fun checkScreenSafety(root: AccessibilityNodeInfo?, actionType: String): AccessibilityActionOutcome? {
        val activePkg = root?.packageName?.toString()?.takeIf { it.isNotBlank() } ?: lastForegroundPackage
        if (AccessibilityGuard.isProtectedPackage(activePkg)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = actionType,
                activePackage = activePkg,
                message = "Action blocked for your security: Zoni AI does not inspect or automate banking, payment, or password-manager screens.",
                failureReason = "protected_banking_or_auth_screen"
            )
        }
        if (root != null) {
            val sampleLabels = collectVisibleLabels(root, 40)
            if (AccessibilityGuard.isSensitiveScreenContent(sampleLabels)) {
                return AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = actionType,
                    activePackage = activePkg,
                    message = "Action blocked for your security: sensitive password, OTP, or payment confirmation screen detected.",
                    failureReason = "sensitive_screen_content"
                )
            }
        }
        return null
    }

    private fun collectVisibleLabels(root: AccessibilityNodeInfo, limit: Int): List<String> {
        val labels = mutableListOf<String>()
        fun traverse(node: AccessibilityNodeInfo?) {
            if (node == null || labels.size >= limit) return
            if (node.isPassword) return
            val text = node.text?.toString()?.trim()
            val desc = node.contentDescription?.toString()?.trim()
            if (!text.isNullOrEmpty()) labels.add(text)
            else if (!desc.isNullOrEmpty()) labels.add(desc)
            for (i in 0 until node.childCount) {
                traverse(node.getChild(i))
                if (labels.size >= limit) return
            }
        }
        traverse(root)
        return labels
    }

    fun readVisibleScreenDetailed(maxItems: Int = 80): AccessibilityActionOutcome {
        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "read_visible_screen",
            activePackage = lastForegroundPackage,
            message = "No active window is currently accessible on screen.",
            failureReason = "no_active_window"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "read_visible_screen")?.let { return it }

        val labels = LinkedHashSet<String>()
        val clickableLabels = LinkedHashSet<String>()
        val editableFields = JSONArray()

        fun traverse(node: AccessibilityNodeInfo?) {
            if (node == null || labels.size >= maxItems) return
            if (node.isPassword) return

            val rawText = node.text?.toString()?.trim().orEmpty()
            val rawDesc = node.contentDescription?.toString()?.trim().orEmpty()
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()?.trim().orEmpty()
            } else {
                ""
            }

            if (node.isEditable && !AccessibilityGuard.isSensitiveInputHint(hint.ifEmpty { rawDesc })) {
                editableFields.put(
                    JSONObject()
                        .put("hint", hint.ifEmpty { rawDesc }.ifEmpty { "Text field" })
                        .put("viewId", node.viewIdResourceName.orEmpty())
                )
            }

            val candidate = when {
                rawText.isNotEmpty() -> rawText
                rawDesc.isNotEmpty() -> rawDesc
                else -> ""
            }
            if (candidate.isNotEmpty() && !AccessibilityGuard.containsOtpOrSecret(candidate)) {
                val safeLabel = AccessibilityGuard.redactSensitiveText(candidate)
                if (safeLabel.isNotBlank()) {
                    labels.add(safeLabel)
                    if (node.isClickable && clickableLabels.size < 25) {
                        clickableLabels.add(safeLabel)
                    }
                }
            }

            for (i in 0 until node.childCount) {
                traverse(node.getChild(i))
                if (labels.size >= maxItems) return
            }
        }
        traverse(root)

        val labelsArray = JSONArray()
        labels.forEach { labelsArray.put(it) }
        val clickableArray = JSONArray()
        clickableLabels.forEach { clickableArray.put(it) }

        val summaryText = labels.joinToString("\n")
        val data = JSONObject()
            .put("activePackage", activePkg)
            .put("labelCount", labels.size)
            .put("visibleText", summaryText)
            .put("labels", labelsArray)
            .put("clickableElements", clickableArray)
            .put("editableFields", editableFields)

        return AccessibilityActionOutcome(
            success = true,
            verified = labels.isNotEmpty(),
            actionType = "read_visible_screen",
            activePackage = activePkg,
            message = if (labels.isNotEmpty()) {
                "Read ${labels.size} visible non-sensitive labels from the current screen."
            } else {
                "No readable non-sensitive text labels were found on the current screen."
            },
            data = data
        )
    }

    fun tapElementByTextDetailed(
        targetText: String,
        ordinalIndex: Int? = null,
        skipDedup: Boolean = false
    ): AccessibilityActionOutcome {
        val query = targetText.trim()
        if (query.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "tap_visible_element",
                activePackage = getActivePackageName(),
                message = "Please specify which visible element to tap.",
                failureReason = "missing_target_text"
            )
        }
        if (AccessibilityGuard.isSensitiveInputHint(query)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "tap_visible_element",
                activePackage = getActivePackageName(),
                message = "Cannot interact with password, PIN, or OTP UI elements.",
                failureReason = "sensitive_target_blocked"
            )
        }

        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "tap_visible_element",
            activePackage = lastForegroundPackage,
            message = "No active Android window is available to tap.",
            failureReason = "no_active_window"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "tap_visible_element")?.let { return it }

        if (!skipDedup && !UiActionDeduplicator.tryAcquire(activePkg, "tap_visible_element", "$query#${ordinalIndex ?: 0}")) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "tap_visible_element",
                activePackage = activePkg,
                message = "Prevented accidental duplicate tap on \"$query\".",
                failureReason = "duplicate_tap_prevented",
                target = query,
                executionStatus = "duplicate_blocked"
            )
        }

        val beforeLabels = collectVisibleLabels(root, 40)

        // 1. Universal cross-app semantic Accessibility resolution (with one delayed-UI retry)
        var (snapshots, nodeMap) = captureNodeSnapshotTree(root)
        var universalRes = UniversalUiAutomationEngine.resolveTarget(snapshots, query, ordinalIndex)
        if (universalRes is UniversalUiResolution.NotFound && universalRes.failureCode == "element_not_found") {
            try {
                Thread.sleep(350L)
            } catch (_: InterruptedException) {
                // ignore
            }
            val refreshedRoot = rootInActiveWindow ?: root
            checkScreenSafety(refreshedRoot, "tap_visible_element")?.let { return it }
            val refreshed = captureNodeSnapshotTree(refreshedRoot)
            snapshots = refreshed.first
            nodeMap = refreshed.second
            universalRes = UniversalUiAutomationEngine.resolveTarget(snapshots, query, ordinalIndex)
        }

        when (val res = universalRes) {
            is UniversalUiResolution.Ambiguous -> {
                val arr = JSONArray()
                res.candidates.forEachIndexed { i, c ->
                    arr.put(JSONObject().put("index", i + 1).put("label", c.label))
                }
                return AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "tap_visible_element",
                    activePackage = activePkg,
                    message = "Multiple visible controls match \"${res.query}\". Please specify which one (e.g., first or second).",
                    failureReason = "multiple_elements",
                    target = query,
                    executionStatus = "multiple_elements",
                    data = JSONObject().put("candidates", arr)
                )
            }
            is UniversalUiResolution.Matched -> {
                val cand = res.candidate
                val liveMatch = nodeMap[cand.matchNode.nodeId]
                val liveClickable = cand.clickableNode?.let { nodeMap[it.nodeId] }
                // Pre-click live revalidation for dynamic layouts
                liveMatch?.refresh()
                liveClickable?.refresh()
                if (liveMatch?.isPassword == true || liveClickable?.isPassword == true) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "tap_visible_element",
                        activePackage = activePkg,
                        message = "Blocked tapping a password field for security.",
                        failureReason = "password_field_blocked"
                    )
                }
                val stillVisible = (liveMatch?.isVisibleToUser != false) && (liveClickable?.isVisibleToUser != false)
                val stillEnabled = (liveMatch?.isEnabled != false) && (liveClickable?.isEnabled != false)
                if (!stillVisible || !stillEnabled) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "tap_visible_element",
                        activePackage = activePkg,
                        message = "Element \"${cand.label}\" moved or became unavailable before clicking.",
                        failureReason = "element_changed_before_click",
                        target = cand.label
                    )
                }
                val clickStartMs = System.currentTimeMillis()
                val (clicked, method) = performSmartClickOnResolvedTarget(liveMatch, liveClickable, cand.bounds)
                if (clicked) {
                    val eventObserved = waitForUiTransitionEvent(clickStartMs, maxWaitMs = 700L)
                    val afterRoot = rootInActiveWindow
                    val afterSnapshots = if (afterRoot != null) captureNodeSnapshotTree(afterRoot, 160).first else emptyList()
                    val verification = UniversalUiAutomationEngine.verifyClickOutcome(
                        beforeLabels = beforeLabels,
                        afterNodes = afterSnapshots,
                        clickedLabel = cand.label,
                        accessibilityEventObserved = eventObserved
                    )
                    return AccessibilityActionOutcome(
                        success = true,
                        verified = verification.stateChanged,
                        actionType = "tap_visible_element",
                        activePackage = afterRoot?.packageName?.toString().orEmpty().ifBlank { activePkg },
                        message = verification.evidence,
                        target = cand.label,
                        executionStatus = verification.status,
                        data = JSONObject()
                            .put("method", method)
                            .put("target", cand.label)
                            .put("rankIndex", res.rankIndex)
                            .put("stateChanged", verification.stateChanged)
                    )
                }
            }
            is UniversalUiResolution.NotFound -> {
                if (res.failureCode == "sensitive_target_blocked" || res.failureCode == "element_index_out_of_range") {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "tap_visible_element",
                        activePackage = activePkg,
                        message = res.reason,
                        failureReason = res.failureCode,
                        target = query,
                        executionStatus = res.failureCode
                    )
                }
            }
        }

        // 2. Fallback: direct AccessibilityNodeInfo lookup for custom views that omit bounds
        val latestRoot = rootInActiveWindow ?: root
        val matchedNode = findBestSemanticNode(latestRoot, query) ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "tap_visible_element",
            activePackage = activePkg,
            message = "Could not find visible UI element \"$query\" on the current screen.",
            failureReason = "element_not_found",
            target = query
        )

        if (matchedNode.isPassword) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "tap_visible_element",
                activePackage = activePkg,
                message = "Blocked tapping a password field for security.",
                failureReason = "password_field_blocked"
            )
        }

        var clickable: AccessibilityNodeInfo? = matchedNode
        while (clickable != null && !clickable.isClickable) {
            clickable = clickable.parent
        }
        if (clickable != null && clickable.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return AccessibilityActionOutcome(
                success = true,
                verified = true,
                actionType = "tap_visible_element",
                activePackage = activePkg,
                message = "Tapped \"$query\" via semantic Accessibility node.",
                target = query,
                data = JSONObject().put("method", "semantic_node_click").put("target", query)
            )
        }

        val rect = Rect()
        matchedNode.getBoundsInScreen(rect)
        if (!rect.isEmpty && rect.centerX() > 0 && rect.centerY() > 0) {
            val tapped = dispatchTapGesture(rect.centerX().toFloat(), rect.centerY().toFloat())
            if (tapped) {
                return AccessibilityActionOutcome(
                    success = true,
                    verified = true,
                    actionType = "tap_visible_element",
                    activePackage = activePkg,
                    message = "Tapped \"$query\" using bounded node gesture.",
                    target = query,
                    data = JSONObject().put("method", "bounded_node_gesture").put("target", query)
                )
            }
        }

        return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "tap_visible_element",
            activePackage = activePkg,
            message = "Found \"$query\" on screen, but it could not be clicked.",
            failureReason = "click_action_rejected",
            target = query
        )
    }

    private fun findBestSemanticNode(root: AccessibilityNodeInfo, query: String): AccessibilityNodeInfo? {
        val exactMatches = root.findAccessibilityNodeInfosByText(query)
        if (!exactMatches.isNullOrEmpty()) {
            val nonPassword = exactMatches.firstOrNull { !it.isPassword && it.isVisibleToUser }
                ?: exactMatches.firstOrNull { !it.isPassword }
            if (nonPassword != null) return nonPassword
        }

        val lowerQuery = query.lowercase()
        var partialFallback: AccessibilityNodeInfo? = null

        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.isPassword) return null
            val text = node.text?.toString()?.trim()?.lowercase().orEmpty()
            val desc = node.contentDescription?.toString()?.trim()?.lowercase().orEmpty()
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()?.trim()?.lowercase().orEmpty()
            } else {
                ""
            }

            if (text == lowerQuery || desc == lowerQuery || hint == lowerQuery) {
                return node
            }
            if (partialFallback == null && (text.contains(lowerQuery) || desc.contains(lowerQuery) || hint.contains(lowerQuery))) {
                partialFallback = node
            }
            for (i in 0 until node.childCount) {
                val found = search(node.getChild(i))
                if (found != null) return found
            }
            return null
        }

        return search(root) ?: partialFallback
    }

    fun scrollScreenDetailed(direction: String): AccessibilityActionOutcome {
        val normalized = direction.trim().lowercase()
        val dirLabel = when {
            normalized.contains("left") || normalized.contains("বাম") -> "left"
            normalized.contains("right") || normalized.contains("ডান") -> "right"
            normalized == "up" || normalized == "scroll_up" || normalized == "swipe_up" || normalized == "backward" -> "up"
            else -> "down"
        }

        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "scroll_screen",
            activePackage = lastForegroundPackage,
            message = "No active window available to scroll $dirLabel.",
            failureReason = "no_active_window"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "scroll_screen")?.let { return it }

        if (dirLabel == "up" || dirLabel == "down") {
            val scrollAction = if (dirLabel == "up") {
                AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            } else {
                AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            }

            fun findScrollableAndScroll(node: AccessibilityNodeInfo?): Boolean {
                if (node == null || node.isPassword) return false
                if (node.isScrollable && node.performAction(scrollAction)) {
                    return true
                }
                for (i in 0 until node.childCount) {
                    if (findScrollableAndScroll(node.getChild(i))) return true
                }
                return false
            }

            if (findScrollableAndScroll(root)) {
                return AccessibilityActionOutcome(
                    success = true,
                    verified = true,
                    actionType = "scroll_screen",
                    activePackage = activePkg,
                    message = "Scrolled $dirLabel on the active list.",
                    data = JSONObject().put("direction", dirLabel).put("method", "semantic_scroll")
                )
            }
        }

        // Gesture swipe fallback (supports up / down / left / right; requires android:canPerformGestures="true")
        val swiped = dispatchSwipeGesture(dirLabel)
        return if (swiped) {
            AccessibilityActionOutcome(
                success = true,
                verified = true,
                actionType = "scroll_screen",
                activePackage = activePkg,
                message = "Swiped $dirLabel on the current screen.",
                data = JSONObject().put("direction", dirLabel).put("method", "dispatch_gesture_swipe")
            )
        } else {
            AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "scroll_screen",
                activePackage = activePkg,
                message = "Could not scroll $dirLabel on the current screen.",
                failureReason = "scroll_failed"
            )
        }
    }

    fun enterTextDetailed(targetHint: String, text: String): AccessibilityActionOutcome {
        val cleanText = text.trim()
        if (cleanText.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "enter_text_in_visible_field",
                activePackage = getActivePackageName(),
                message = "No text was provided to enter.",
                failureReason = "empty_text"
            )
        }
        if (AccessibilityGuard.isSensitiveInputHint(targetHint)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "enter_text_in_visible_field",
                activePackage = getActivePackageName(),
                message = "Blocked entering text into a password, PIN, or OTP field.",
                failureReason = "password_field_blocked"
            )
        }

        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "enter_text_in_visible_field",
            activePackage = lastForegroundPackage,
            message = "No active window available to enter text.",
            failureReason = "no_active_window"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "enter_text_in_visible_field")?.let { return it }

        val normalizedHint = targetHint.trim().lowercase()
        var fallbackEditable: AccessibilityNodeInfo? = null

        fun findEditable(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.isEditable) {
                if (node.isPassword) return null
                val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    node.hintText?.toString().orEmpty()
                } else {
                    ""
                }
                val desc = node.contentDescription?.toString().orEmpty()
                val currentTxt = node.text?.toString().orEmpty()
                if (AccessibilityGuard.isSensitiveInputHint(hint) || AccessibilityGuard.isSensitiveInputHint(desc)) {
                    return null
                }
                if (fallbackEditable == null) fallbackEditable = node
                if (normalizedHint.isEmpty() ||
                    hint.lowercase().contains(normalizedHint) ||
                    desc.lowercase().contains(normalizedHint) ||
                    currentTxt.lowercase().contains(normalizedHint) ||
                    node.isFocused
                ) {
                    return node
                }
            }
            for (i in 0 until node.childCount) {
                val found = findEditable(node.getChild(i))
                if (found != null) return found
            }
            return null
        }

        val target = findEditable(root) ?: fallbackEditable ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "enter_text_in_visible_field",
            activePackage = activePkg,
            message = "Could not find a non-password editable text field on the current screen.",
            failureReason = "editable_field_not_found"
        )

        if (target.isPassword) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "enter_text_in_visible_field",
                activePackage = activePkg,
                message = "Blocked entering text into a password field.",
                failureReason = "password_field_blocked"
            )
        }

        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanText)
        }
        val setOk = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        if (!setOk) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "enter_text_in_visible_field",
                activePackage = activePkg,
                message = "The active input field rejected automated text entry.",
                failureReason = "set_text_rejected"
            )
        }

        target.refresh()
        val verifiedText = target.text?.toString()?.contains(cleanText, ignoreCase = true) == true
        return AccessibilityActionOutcome(
            success = true,
            verified = verifiedText,
            actionType = "enter_text_in_visible_field",
            activePackage = activePkg,
            message = if (verifiedText) {
                "Entered text into the visible input field and verified it."
            } else {
                "Submitted text to the visible input field."
            },
            data = JSONObject().put("verifiedTextMatch", verifiedText)
        )
    }

    fun performGlobalNavigationDetailed(action: String): AccessibilityActionOutcome {
        val activePkg = getActivePackageName()
        return when (action.trim().lowercase()) {
            "home", "go_home" -> {
                val ok = performGlobalAction(GLOBAL_ACTION_HOME)
                AccessibilityActionOutcome(
                    success = ok,
                    verified = ok,
                    actionType = "go_home",
                    activePackage = activePkg,
                    message = if (ok) "Returned to the Android Home screen." else "Could not navigate to Home.",
                    failureReason = if (ok) null else "global_home_failed"
                )
            }
            "back", "go_back" -> {
                val ok = performGlobalAction(GLOBAL_ACTION_BACK)
                AccessibilityActionOutcome(
                    success = ok,
                    verified = ok,
                    actionType = "go_back",
                    activePackage = activePkg,
                    message = if (ok) "Navigated Back." else "Could not perform Back navigation.",
                    failureReason = if (ok) null else "global_back_failed"
                )
            }
            "recents" -> {
                val ok = performGlobalAction(GLOBAL_ACTION_RECENTS)
                AccessibilityActionOutcome(
                    success = ok,
                    verified = ok,
                    actionType = "recents",
                    activePackage = activePkg,
                    message = if (ok) "Opened Recent Apps." else "Could not open Recent Apps.",
                    failureReason = if (ok) null else "global_recents_failed"
                )
            }
            "notifications" -> {
                val ok = performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
                AccessibilityActionOutcome(
                    success = ok,
                    verified = ok,
                    actionType = "open_notification_shade",
                    activePackage = activePkg,
                    message = if (ok) "Opened Notification Shade." else "Could not open Notification Shade.",
                    failureReason = if (ok) null else "global_notifications_failed"
                )
            }
            else -> AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = action,
                activePackage = activePkg,
                message = "Unsupported navigation command: $action",
                failureReason = "unsupported_navigation_command"
            )
        }
    }

    /**
     * Executes a validated multi-step UI workflow (e.g., verify active app -> tap Search -> enter query).
     * Before EVERY step verifies safety, expected active package, and target element.
     * Immediately ABORTS and reports the exact failed step if any precondition or verification fails.
     */
    fun executeVerifiedWorkflow(stepsJson: String): AccessibilityActionOutcome {
        val steps = try {
            JSONArray(stepsJson)
        } catch (_: Exception) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "verified_workflow",
                activePackage = getActivePackageName(),
                message = "Invalid workflow step specification.",
                failureReason = "invalid_workflow_json"
            )
        }

        if (steps.length() == 0 || steps.length() > 8) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "verified_workflow",
                activePackage = getActivePackageName(),
                message = "Workflow must contain between 1 and 8 validated steps.",
                failureReason = "invalid_workflow_length"
            )
        }

        val completedSteps = JSONArray()
        for (i in 0 until steps.length()) {
            val step = steps.optJSONObject(i) ?: continue
            val stepType = step.optString("type", "").trim().lowercase()
            val expectedPackage = step.optString("expectedPackage", "").trim()

            // Verify screen safety and expected active app BEFORE executing every step
            val currentRoot = rootInActiveWindow
            checkScreenSafety(currentRoot, "verified_workflow")?.let { blocked ->
                return blocked
            }
            if (expectedPackage.isNotEmpty()) {
                val activePkg = getActivePackageName()
                if (!activePkg.equals(expectedPackage, ignoreCase = true)) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "verified_workflow",
                        activePackage = activePkg,
                        message = "Workflow stopped at step ${i + 1}: expected app \"$expectedPackage\" in foreground, found \"$activePkg\".",
                        failureReason = "unexpected_foreground_app",
                        data = JSONObject().put("completedSteps", completedSteps).put("failedStepIndex", i)
                    )
                }
            }

            val stepResult = when (stepType) {
                "wait" -> {
                    val waitMs = step.optLong("ms", 500L).coerceIn(100L, 2500L)
                    try {
                        Thread.sleep(waitMs)
                    } catch (_: InterruptedException) {
                        // ignore
                    }
                    AccessibilityActionOutcome(
                        success = true,
                        verified = true,
                        actionType = "wait",
                        activePackage = getActivePackageName(),
                        message = "Waited ${waitMs}ms for UI update."
                    )
                }
                "tap" -> tapElementByTextDetailed(step.optString("target", ""))
                "enter_text" -> enterTextDetailed(step.optString("targetHint", ""), step.optString("text", ""))
                "scroll" -> scrollScreenDetailed(step.optString("direction", "down"))
                "back" -> performGlobalNavigationDetailed("back")
                "home" -> performGlobalNavigationDetailed("home")
                "read_screen" -> readVisibleScreenDetailed(50)
                else -> AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = stepType,
                    activePackage = getActivePackageName(),
                    message = "Workflow stopped at step ${i + 1}: disallowed step type \"$stepType\".",
                    failureReason = "disallowed_workflow_step"
                )
            }

            if (!stepResult.success) {
                return AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = "verified_workflow",
                    activePackage = stepResult.activePackage,
                    message = "Workflow stopped at step ${i + 1} ($stepType): ${stepResult.message}",
                    failureReason = stepResult.failureReason ?: "workflow_step_failed",
                    data = JSONObject().put("completedSteps", completedSteps).put("failedStepIndex", i)
                )
            }

            completedSteps.put(
                JSONObject()
                    .put("stepIndex", i)
                    .put("type", stepType)
                    .put("verified", stepResult.verified)
                    .put("message", stepResult.message)
            )
        }

        return AccessibilityActionOutcome(
            success = true,
            verified = true,
            actionType = "verified_workflow",
            activePackage = getActivePackageName(),
            message = "Completed all ${completedSteps.length()} verified workflow steps.",
            data = JSONObject().put("completedSteps", completedSteps)
        )
    }

    private fun dispatchTapGesture(x: Float, y: Float): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 80L))
            .build()
        return dispatchGestureBlocking(gesture)
    }

    private fun dispatchSwipeGesture(direction: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val metrics = resources.displayMetrics
        val centerX = metrics.widthPixels * 0.5f
        val centerY = metrics.heightPixels * 0.5f
        val leftX = metrics.widthPixels * 0.18f
        val rightX = metrics.widthPixels * 0.82f
        val topY = metrics.heightPixels * 0.25f
        val bottomY = metrics.heightPixels * 0.75f

        val path = Path().apply {
            when (direction) {
                "up" -> {
                    // Swipe finger down to scroll content upward
                    moveTo(centerX, topY)
                    lineTo(centerX, bottomY)
                }
                "left" -> {
                    // Swipe finger right-to-left
                    moveTo(rightX, centerY)
                    lineTo(leftX, centerY)
                }
                "right" -> {
                    // Swipe finger left-to-right
                    moveTo(leftX, centerY)
                    lineTo(rightX, centerY)
                }
                else -> {
                    // Swipe finger up to scroll content downward
                    moveTo(centerX, bottomY)
                    lineTo(centerX, topY)
                }
            }
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 280L))
            .build()
        return dispatchGestureBlocking(gesture)
    }

    private fun dispatchGestureBlocking(gesture: GestureDescription): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val latch = CountDownLatch(1)
        val completed = AtomicBoolean(false)
        val dispatched = dispatchGesture(
            gesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    completed.set(true)
                    latch.countDown()
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    completed.set(false)
                    latch.countDown()
                }
            },
            null
        )
        if (!dispatched) return false
        try {
            latch.await(1200L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            return false
        }
        return completed.get()
    }

    // ========================================================================
    // SNAPSHOT TREE & SMART CLICK HELPERS (YOUTUBE + WHATSAPP)
    // ========================================================================

    private fun captureNodeSnapshotTree(
        root: AccessibilityNodeInfo,
        maxNodes: Int = 350
    ): Pair<List<AccessibleNodeSnapshot>, Map<Int, AccessibilityNodeInfo>> {
        val snapshots = mutableListOf<AccessibleNodeSnapshot>()
        val nodeMap = HashMap<Int, AccessibilityNodeInfo>()
        var nextId = 1

        fun walk(node: AccessibilityNodeInfo?, parentId: Int?) {
            if (node == null || snapshots.size >= maxNodes) return
            if (node.isPassword) return

            val id = nextId++
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()
            } else {
                null
            }

            val snap = AccessibleNodeSnapshot(
                nodeId = id,
                parentId = parentId,
                viewIdResourceName = node.viewIdResourceName,
                className = node.className?.toString(),
                text = node.text?.toString(),
                contentDescription = node.contentDescription?.toString(),
                hintText = hint,
                isClickable = node.isClickable,
                isEnabled = node.isEnabled,
                isVisibleToUser = node.isVisibleToUser,
                isEditable = node.isEditable,
                isPassword = node.isPassword,
                bounds = AccessibleRect(rect.left, rect.top, rect.right, rect.bottom)
            )
            snapshots.add(snap)
            nodeMap[id] = node

            for (i in 0 until node.childCount) {
                walk(node.getChild(i), id)
                if (snapshots.size >= maxNodes) return
            }
        }
        walk(root, null)
        return Pair(snapshots, nodeMap)
    }

    /**
     * Executes semantic ACTION_CLICK first (target node -> nearest clickable parent),
     * falling back to a bounded dispatchGesture ONLY on the verified visible element's exact bounds.
     * NEVER clicks arbitrary fixed screen coordinates.
     */
    private fun performSmartClickOnResolvedTarget(
        targetNode: AccessibilityNodeInfo?,
        clickableAncestor: AccessibilityNodeInfo?,
        verifiedBounds: AccessibleRect
    ): Pair<Boolean, String> {
        if (targetNode != null && !targetNode.isPassword && targetNode.isClickable && targetNode.isEnabled) {
            if (targetNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                return Pair(true, "semantic_node_click")
            }
        }
        if (clickableAncestor != null && !clickableAncestor.isPassword && clickableAncestor.isEnabled) {
            if (clickableAncestor.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                return Pair(true, "semantic_parent_click")
            }
        }
        // Walk live parent chain as additional safety net
        var walk: AccessibilityNodeInfo? = targetNode?.parent
        var depth = 0
        while (walk != null && depth < 6) {
            if (walk.isPassword) break
            if (walk.isClickable && walk.isEnabled) {
                if (walk.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return Pair(true, "semantic_parent_click")
                }
                break
            }
            walk = walk.parent
            depth++
        }
        // Bounded gesture fallback ONLY on verified visible bounds
        if (verifiedBounds.isValidVisible && verifiedBounds.centerX > 0f && verifiedBounds.centerY > 0f) {
            val tapped = dispatchTapGesture(verifiedBounds.centerX, verifiedBounds.centerY)
            if (tapped) {
                return Pair(true, "bounded_bounds_gesture")
            }
        }
        return Pair(false, "click_rejected")
    }

    private fun waitForUiTransitionEvent(sinceMs: Long, maxWaitMs: Long = 900L): Boolean {
        val deadline = System.currentTimeMillis() + maxWaitMs
        while (System.currentTimeMillis() < deadline) {
            if (lastWindowStateChangeMs > sinceMs || lastWindowContentChangeMs > sinceMs) {
                try {
                    Thread.sleep(220L)
                } catch (_: InterruptedException) {
                    // ignore
                }
                return true
            }
            try {
                Thread.sleep(90L)
            } catch (_: InterruptedException) {
                break
            }
        }
        return lastWindowStateChangeMs > sinceMs || lastWindowContentChangeMs > sinceMs
    }

    // ========================================================================
    // PART 1 — ADVANCED YOUTUBE CLICK ENGINE (LIVE EXECUTION + VERIFICATION)
    // ========================================================================

    fun clickYouTubeVideo(
        index: Int? = null,
        targetHint: String = "",
        titleQuery: String = "",
        actionTypeName: String = "click_youtube_video"
    ): AccessibilityActionOutcome {
        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = actionTypeName,
            activePackage = lastForegroundPackage,
            message = "No active Android window is accessible to click a YouTube video.",
            failureReason = "no_active_window",
            target = titleQuery.ifBlank { targetHint.ifBlank { index?.let { "video #$it" } ?: "youtube_video" } },
            executionStatus = "failed"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, actionTypeName)?.let { return it }

        if (!YouTubeClickEngine.isYouTubePackage(activePkg)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = actionTypeName,
                activePackage = activePkg,
                message = "YouTube is not currently open on screen (active app: ${activePkg.ifBlank { "unknown" }}). Please open YouTube first.",
                failureReason = "youtube_not_in_foreground",
                target = titleQuery.ifBlank { targetHint },
                executionStatus = "youtube_not_in_foreground"
            )
        }

        val beforeLabels = collectVisibleLabels(root, 40)
        var (snapshots, nodeMap) = captureNodeSnapshotTree(root)
        val hintLower = targetHint.trim().lowercase()
        val playbackKind = when {
            hintLower == "pause_video" || hintLower == "pause_button" || hintLower == "pause" || hintLower.contains("pause") || hintLower.contains("পজ") -> "pause"
            hintLower == "stop_video" || hintLower == "stop_button" || hintLower == "stop" || hintLower.contains("stop") || hintLower.contains("স্টপ") -> "stop"
            hintLower == "play_button" || hintLower == "play_video" || hintLower == "resume_video" || hintLower == "play" || hintLower.contains("play button") || hintLower.contains("প্লে বাটন") -> "play"
            else -> null
        }

        val dedupTarget = titleQuery.ifBlank { targetHint.ifBlank { index?.toString().orEmpty() } }
        if (!UiActionDeduplicator.tryAcquire(activePkg, actionTypeName, dedupTarget)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = actionTypeName,
                activePackage = activePkg,
                message = "Prevented accidental duplicate YouTube action for \"$dedupTarget\".",
                failureReason = "duplicate_tap_prevented",
                target = dedupTarget,
                executionStatus = "duplicate_blocked"
            )
        }

        // Handle explicit YouTube Ad-Skip / Popup-Dismissal or Navigation Tab requests (Home/Shorts/Search/Subscriptions)
        val wantsSkipAd = hintLower.contains("skip") || hintLower.contains("স্কিপ") || hintLower.contains("स्किप") || hintLower.contains("dismiss")
        if (wantsSkipAd) {
            val adCtrl = YouTubeNavigationAndAdEngine.findAdSkipOrPopupDismiss(snapshots)
            if (adCtrl != null) {
                val liveNode = nodeMap[adCtrl.node.nodeId]
                val liveClick = adCtrl.clickableNode?.let { nodeMap[it.nodeId] }
                val (ok, method) = performSmartClickOnResolvedTarget(liveNode, liveClick, adCtrl.bounds)
                return AccessibilityActionOutcome(
                    success = ok,
                    verified = ok,
                    actionType = actionTypeName,
                    activePackage = activePkg,
                    message = if (ok) "Clicked YouTube \"${adCtrl.label}\" via $method." else "Found \"${adCtrl.label}\", but click was rejected.",
                    failureReason = if (ok) null else "youtube_click_rejected",
                    target = adCtrl.label,
                    executionStatus = if (ok) "youtube_ad_dismissed" else "failed"
                )
            }
        }

        val tabHint = when {
            hintLower.contains("shorts") || hintLower.contains("শর্টস") || hintLower.contains("शॉर्ट्स") -> "shorts"
            hintLower == "home" || hintLower.contains("youtube home") || hintLower.contains("হোম") -> "home"
            hintLower.contains("subscriptions") || hintLower.contains("সাবস্ক্রিপশন") -> "subscriptions"
            hintLower == "search" || hintLower.contains("youtube search") -> "search"
            else -> null
        }
        if (tabHint != null && titleQuery.isBlank() && index == null) {
            val tabCtrl = YouTubeNavigationAndAdEngine.findNavigationTab(snapshots, tabHint)
            if (tabCtrl != null) {
                val liveNode = nodeMap[tabCtrl.node.nodeId]
                val liveClick = tabCtrl.clickableNode?.let { nodeMap[it.nodeId] }
                val preMs = System.currentTimeMillis()
                val (ok, method) = performSmartClickOnResolvedTarget(liveNode, liveClick, tabCtrl.bounds)
                val transitioned = ok && waitForUiTransitionEvent(preMs, 900L)
                return AccessibilityActionOutcome(
                    success = ok,
                    verified = transitioned,
                    actionType = actionTypeName,
                    activePackage = activePkg,
                    message = if (ok) "Opened YouTube \"${tabCtrl.label}\" tab via $method." else "Could not tap YouTube \"${tabCtrl.label}\" tab.",
                    failureReason = if (ok) null else "youtube_click_rejected",
                    target = tabCtrl.label,
                    executionStatus = if (transitioned) "youtube_screen_transitioned" else if (ok) "executed" else "failed"
                )
            }
        }

        // Automatically dismiss blocking YouTube promo popups if present before resolving video target
        YouTubeNavigationAndAdEngine.findAdSkipOrPopupDismiss(snapshots)?.let { popup ->
            if (popup.kind == "dismiss_popup") {
                val liveNode = nodeMap[popup.node.nodeId]
                val liveClick = popup.clickableNode?.let { nodeMap[it.nodeId] }
                val (dismissed, _) = performSmartClickOnResolvedTarget(liveNode, liveClick, popup.bounds)
                if (dismissed) {
                    try { Thread.sleep(320L) } catch (_: InterruptedException) {}
                    val refreshed = captureNodeSnapshotTree(rootInActiveWindow ?: root)
                    snapshots = refreshed.first
                    nodeMap = refreshed.second
                }
            }
        }

        var resolution = YouTubeClickEngine.resolveVideoTarget(snapshots, index, targetHint, titleQuery)

        // If Play/Pause/Stop overlay controls auto-hid on YouTube watch screen, tap the player surface once to reveal them
        if (resolution is YouTubeTargetResolution.NotFound && playbackKind != null) {
            val playerSurface = YouTubeClickEngine.findPlayerSurface(snapshots)
            if (playerSurface != null) {
                val liveSurface = nodeMap[playerSurface.nodeId]
                val (revealed, _) = performSmartClickOnResolvedTarget(liveSurface, liveSurface, playerSurface.bounds)
                if (revealed) {
                    try {
                        Thread.sleep(360L)
                    } catch (_: InterruptedException) {
                        // ignore
                    }
                    val refreshedRoot = rootInActiveWindow ?: root
                    val refreshedTree = captureNodeSnapshotTree(refreshedRoot)
                    snapshots = refreshedTree.first
                    nodeMap = refreshedTree.second
                    resolution = YouTubeClickEngine.resolveVideoTarget(snapshots, index, targetHint, titleQuery)
                }
            }
        }

        // Bounded dynamic scroll-and-find for off-screen YouTube videos when searching by titleQuery
        if (resolution is YouTubeTargetResolution.NotFound && titleQuery.isNotBlank() && playbackKind == null) {
            for (attempt in 1..2) {
                val scrolled = scrollScreenDetailed("down").success
                if (!scrolled) break
                try { Thread.sleep(450L) } catch (_: InterruptedException) {}
                val refreshedRoot = rootInActiveWindow ?: break
                val refreshedTree = captureNodeSnapshotTree(refreshedRoot)
                snapshots = refreshedTree.first
                nodeMap = refreshedTree.second
                resolution = YouTubeClickEngine.resolveVideoTarget(snapshots, index, targetHint, titleQuery)
                if (resolution !is YouTubeTargetResolution.NotFound) break
            }
        }

        return when (resolution) {
            is YouTubeTargetResolution.NotFound -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = actionTypeName,
                activePackage = activePkg,
                message = resolution.reason,
                failureReason = resolution.failureCode,
                target = dedupTarget,
                executionStatus = resolution.failureCode
            )
            is YouTubeTargetResolution.Ambiguous -> {
                val arr = JSONArray()
                resolution.candidates.forEachIndexed { i, c ->
                    arr.put(JSONObject().put("index", i + 1).put("title", c.title))
                }
                AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = actionTypeName,
                    activePackage = activePkg,
                    message = "Multiple visible YouTube videos match \"${resolution.query}\". Please specify which one (e.g., first or second video).",
                    failureReason = "ambiguous_target",
                    target = resolution.query,
                    executionStatus = "ambiguous_target",
                    data = JSONObject().put("candidates", arr).put("query", resolution.query)
                )
            }
            is YouTubeTargetResolution.Matched -> {
                val cand = resolution.candidate
                val liveTarget = nodeMap[cand.matchNode.nodeId]
                val liveClickable = cand.clickableNode?.let { nodeMap[it.nodeId] }
                val preClickMs = System.currentTimeMillis()

                val (clicked, method) = performSmartClickOnResolvedTarget(liveTarget, liveClickable, cand.bounds)
                if (!clicked) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = actionTypeName,
                        activePackage = activePkg,
                        message = "Found YouTube target \"${cand.title}\", but neither semantic click nor bounded gesture succeeded.",
                        failureReason = "youtube_click_rejected",
                        target = cand.title,
                        executionStatus = "failed"
                    )
                }

                val eventObserved = waitForUiTransitionEvent(preClickMs, 1000L)
                val postRoot = rootInActiveWindow
                val postPkg = postRoot?.packageName?.toString().orEmpty().ifBlank { getActivePackageName() }
                val postSnapshots = if (postRoot != null) captureNodeSnapshotTree(postRoot).first else emptyList()

                val verification = if (playbackKind != null) {
                    YouTubeClickEngine.verifyPlaybackControlResult(
                        controlType = playbackKind,
                        afterNodes = postSnapshots,
                        accessibilityEventObserved = eventObserved
                    )
                } else {
                    YouTubeClickEngine.verifyWatchScreenOpened(
                        beforeLabels = beforeLabels,
                        afterNodes = postSnapshots,
                        clickedTitle = cand.title,
                        activePackage = postPkg,
                        accessibilityEventObserved = eventObserved
                    )
                }

                AccessibilityActionOutcome(
                    success = true,
                    verified = verification.openedWatchScreen,
                    actionType = actionTypeName,
                    activePackage = postPkg,
                    message = if (verification.openedWatchScreen) {
                        "Clicked YouTube target \"${cand.title}\" (#${resolution.rankIndex}) via $method. ${verification.evidence}"
                    } else {
                        "Clicked YouTube target \"${cand.title}\" (#${resolution.rankIndex}) via $method, but could not verify the screen state changed. ${verification.evidence}"
                    },
                    failureReason = if (verification.openedWatchScreen) null else "watch_screen_unverified",
                    target = cand.title,
                    executionStatus = verification.status,
                    data = JSONObject()
                        .put("target", cand.title)
                        .put("title", cand.title)
                        .put("rankIndex", resolution.rankIndex)
                        .put("method", method)
                        .put("isPlayButton", cand.isPlayButton)
                        .put("isThumbnail", cand.isThumbnail)
                        .put("evidence", verification.evidence)
                )
            }
        }
    }

    fun clickFacebookControl(targetText: String, index: Int? = null): AccessibilityActionOutcome {
        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "click_visible_element",
            activePackage = lastForegroundPackage,
            message = "No active Android window is accessible to tap a Facebook control.",
            failureReason = "no_active_window",
            target = targetText,
            executionStatus = "failed"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "click_visible_element")?.let { return it }

        if (!UiActionDeduplicator.tryAcquire(activePkg, "click_facebook_control", "$targetText#${index ?: 0}")) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visible_element",
                activePackage = activePkg,
                message = "Prevented accidental duplicate tap on Facebook \"$targetText\".",
                failureReason = "duplicate_tap_prevented",
                target = targetText,
                executionStatus = "duplicate_blocked"
            )
        }

        val (snapshots, nodeMap) = captureNodeSnapshotTree(root)
        return when (val resolution = FacebookUiControlEngine.resolveControl(snapshots, targetText, index)) {
            is FacebookUiResolution.NotFound -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visible_element",
                activePackage = activePkg,
                message = resolution.reason,
                failureReason = resolution.failureCode,
                target = targetText,
                executionStatus = resolution.failureCode
            )
            is FacebookUiResolution.Ambiguous -> {
                val arr = JSONArray()
                resolution.candidates.forEachIndexed { i, c ->
                    arr.put(JSONObject().put("index", i + 1).put("label", c.label).put("category", c.category))
                }
                AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "click_visible_element",
                    activePackage = activePkg,
                    message = "Multiple visible Facebook controls match \"${resolution.query}\". Please specify which one (e.g., first or second).",
                    failureReason = "ambiguous_target",
                    target = resolution.query,
                    executionStatus = "ambiguous_target",
                    data = JSONObject().put("candidates", arr).put("query", resolution.query)
                )
            }
            is FacebookUiResolution.Matched -> {
                val cand = resolution.candidate
                val liveTarget = nodeMap[cand.matchNode.nodeId]
                val liveClickable = cand.clickableNode?.let { nodeMap[it.nodeId] }
                val preClickMs = System.currentTimeMillis()
                val (clicked, method) = performSmartClickOnResolvedTarget(liveTarget, liveClickable, cand.bounds)
                if (!clicked) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "click_visible_element",
                        activePackage = activePkg,
                        message = "Found Facebook control \"${cand.label}\", but the tap was rejected.",
                        failureReason = "facebook_click_rejected",
                        target = cand.label,
                        executionStatus = "failed"
                    )
                }
                val transitioned = waitForUiTransitionEvent(preClickMs, 850L)
                AccessibilityActionOutcome(
                    success = true,
                    verified = transitioned,
                    actionType = "click_visible_element",
                    activePackage = getActivePackageName(),
                    message = if (transitioned) {
                        "Tapped Facebook \"${cand.label}\" (${cand.category}) via $method and observed UI update."
                    } else {
                        "Tapped Facebook \"${cand.label}\" (${cand.category}) via $method."
                    },
                    target = cand.label,
                    executionStatus = if (transitioned) "facebook_control_clicked" else "clicked_unverified",
                    data = JSONObject()
                        .put("label", cand.label)
                        .put("category", cand.category)
                        .put("rankIndex", resolution.rankIndex)
                        .put("method", method)
                )
            }
        }
    }

    fun clickVisibleElementAdvanced(targetText: String, index: Int? = null): AccessibilityActionOutcome {
        val activePkg = getActivePackageName()
        val lower = targetText.trim().lowercase()
        // Route YouTube-specific visible requests (thumbnail / play / pause / stop / video) to the YouTube Click Engine automatically
        if (YouTubeClickEngine.isYouTubePackage(activePkg) &&
            (lower.contains("video") || lower.contains("ভিডিও") || lower.contains("वीडियो") ||
                lower.contains("thumbnail") || lower.contains("থাম্বনেইল") ||
                lower.contains("play") || lower.contains("প্লে") ||
                lower.contains("pause") || lower.contains("পজ") ||
                lower.contains("stop") || lower.contains("স্টপ"))
        ) {
            return clickYouTubeVideo(index = index, targetHint = targetText, titleQuery = "", actionTypeName = "click_visible_element")
        }
        // Route Facebook visible controls (Like, Comment, Share, Menu, Notifications, Search, tabs) to FacebookUiControlEngine
        if (FacebookUiControlEngine.isFacebookPackage(activePkg)) {
            val fbOutcome = clickFacebookControl(targetText, index)
            if (fbOutcome.success || fbOutcome.failureReason != "facebook_control_not_found") {
                return fbOutcome
            }
            // Fall back to universal Accessibility matching for custom Facebook labels/posts
            return tapElementByTextDetailed(targetText, index, skipDedup = true)
                .copy(actionType = "click_visible_element", target = targetText)
        }
        if (!UiActionDeduplicator.tryAcquire(activePkg, "click_visible_element", "$targetText#${index ?: 0}")) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visible_element",
                activePackage = activePkg,
                message = "Prevented accidental duplicate tap on \"$targetText\".",
                failureReason = "duplicate_tap_prevented",
                target = targetText,
                executionStatus = "duplicate_blocked"
            )
        }
        val directAttempt = tapElementByTextDetailed(targetText, index, skipDedup = true)
            .copy(actionType = "click_visible_element", target = targetText)
        if (directAttempt.success || directAttempt.failureReason != "element_not_found" || index != null) {
            return directAttempt
        }
        // Bounded scroll-and-find for off-screen visible elements (max 2 scrolls)
        for (attempt in 1..2) {
            if (!scrollScreenDetailed("down").success) break
            try { Thread.sleep(420L) } catch (_: InterruptedException) {}
            val retryAttempt = tapElementByTextDetailed(targetText, null, skipDedup = true)
                .copy(actionType = "click_visible_element", target = targetText)
            if (retryAttempt.success || retryAttempt.failureReason != "element_not_found") {
                return retryAttempt
            }
        }
        return directAttempt
    }

    // ========================================================================
    // PART 2E — WHATSAPP SAFE SINGLE-MESSAGE & SINGLE-CHAT DELETION WORKFLOWS
    // ========================================================================

    private fun performLongPressOnTarget(
        liveTarget: AccessibilityNodeInfo?,
        liveClickable: AccessibilityNodeInfo?,
        bounds: AccessibleRect
    ): Pair<Boolean, String> {
        val nodeToPress = when {
            liveTarget != null && liveTarget.isLongClickable -> liveTarget
            liveClickable != null && liveClickable.isLongClickable -> liveClickable
            else -> {
                var p = liveTarget?.parent
                var depth = 0
                var found: AccessibilityNodeInfo? = null
                while (p != null && depth < 4) {
                    if (p.isLongClickable) {
                        found = p
                        break
                    }
                    p = p.parent
                    depth++
                }
                found
            }
        }
        if (nodeToPress != null) {
            val ok = try {
                nodeToPress.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)
            } catch (_: Exception) {
                false
            }
            if (ok) return Pair(true, "accessibility_long_click")
        }
        if (bounds.isValidVisible && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            val cx = bounds.centerX.toFloat().coerceAtLeast(1f)
            val cy = bounds.centerY.toFloat().coerceAtLeast(1f)
            val path = Path().apply { moveTo(cx, cy) }
            val stroke = GestureDescription.StrokeDescription(path, 0L, 750L)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            val latch = CountDownLatch(1)
            val succeeded = AtomicBoolean(false)
            val dispatched = dispatchGesture(
                gesture,
                object : GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) {
                        succeeded.set(true)
                        latch.countDown()
                    }
                    override fun onCancelled(gestureDescription: GestureDescription?) {
                        succeeded.set(false)
                        latch.countDown()
                    }
                },
                null
            )
            if (dispatched) {
                try { latch.await(1500L, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) {}
                if (succeeded.get()) return Pair(true, "bounded_long_press_gesture")
            }
        }
        return Pair(false, "none")
    }

    /**
     * Workflow A: Safely delete ONE selected message inside an active WhatsApp conversation.
     * - Strictly requires user to be inside a conversation (never runs on chat list).
     * - Verifies exactly 1 message is selected after long-press (blocks multi-select).
     * - Distinguishes "Delete for me" vs "Delete for everyone" explicitly.
     * - If `confirmed == false`, stops safely before tapping final delete and returns preview data.
     */
    fun deleteSingleWhatsAppMessage(
        messageQuery: String = "",
        selectLastMessage: Boolean = false,
        scope: WhatsAppDeleteScope = WhatsAppDeleteScope.DELETE_FOR_ME,
        confirmed: Boolean = false
    ): AccessibilityActionOutcome {
        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "whatsapp_delete_message",
            activePackage = lastForegroundPackage,
            message = "No active Android window is accessible to inspect WhatsApp.",
            failureReason = "no_active_window",
            executionStatus = "failed"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "whatsapp_delete_message")?.let { return it }

        if (!WhatsAppAutomationValidator.isWhatsAppPackage(activePkg)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "whatsapp_delete_message",
                activePackage = activePkg,
                message = "WhatsApp is not currently open on screen. Please open the target WhatsApp chat first.",
                failureReason = "whatsapp_not_in_foreground",
                executionStatus = "whatsapp_not_in_foreground"
            )
        }

        val (snapshots, nodeMap) = captureNodeSnapshotTree(root)
        val resolution = WhatsAppDeletionEngine.resolveSingleMessageBubble(
            nodes = snapshots,
            messageQuery = messageQuery,
            selectLastMessage = selectLastMessage
        )

        return when (resolution) {
            is WhatsAppMessageTargetResolution.NotFound -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "whatsapp_delete_message",
                activePackage = activePkg,
                message = resolution.reason,
                failureReason = resolution.failureCode,
                target = messageQuery,
                executionStatus = resolution.failureCode
            )
            is WhatsAppMessageTargetResolution.Ambiguous -> {
                val arr = JSONArray()
                resolution.candidates.forEachIndexed { idx, cand ->
                    arr.put(JSONObject().put("index", idx + 1).put("text", cand.text.take(80)))
                }
                AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "whatsapp_delete_message",
                    activePackage = activePkg,
                    message = "Multiple visible messages match \"${resolution.query}\". Please specify the exact message so I never delete the wrong one.",
                    failureReason = "ambiguous_target",
                    target = resolution.query,
                    executionStatus = "ambiguous_target",
                    data = JSONObject().put("candidates", arr)
                )
            }
            is WhatsAppMessageTargetResolution.Matched -> {
                val targetBubble = resolution.candidate
                val scopeLabel = if (scope == WhatsAppDeleteScope.DELETE_FOR_EVERYONE) "Delete for everyone" else "Delete for me"
                if (!confirmed) {
                    return AccessibilityActionOutcome(
                        success = true,
                        verified = true,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "Found single WhatsApp message \"${targetBubble.text.take(80)}\". Please confirm before I execute \"$scopeLabel\".",
                        target = targetBubble.text.take(80),
                        executionStatus = "awaiting_confirmation",
                        data = JSONObject()
                            .put("messageText", targetBubble.text)
                            .put("scope", scope.wireName)
                            .put("scopeLabel", scopeLabel)
                    )
                }

                val liveTarget = nodeMap[targetBubble.node.nodeId]
                val liveClickable = targetBubble.longClickableNode?.let { nodeMap[it.nodeId] }
                val (pressed, pressMethod) = performLongPressOnTarget(liveTarget, liveClickable, targetBubble.bounds)
                if (!pressed) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "Located the message bubble, but long-press selection could not be dispatched.",
                        failureReason = "long_press_failed",
                        target = targetBubble.text.take(80),
                        executionStatus = "failed"
                    )
                }
                try { Thread.sleep(450L) } catch (_: InterruptedException) {}

                val afterSelectRoot = rootInActiveWindow ?: root
                val (afterSelectSnapshots, afterSelectMap) = captureNodeSnapshotTree(afterSelectRoot)
                if (!WhatsAppDeletionEngine.verifySingleSelectionActive(afterSelectSnapshots)) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "Aborted deletion because WhatsApp did not confirm exactly 1 selected message.",
                        failureReason = "single_selection_unverified",
                        target = targetBubble.text.take(80),
                        executionStatus = "safety_aborted"
                    )
                }

                val deleteIcon = WhatsAppDeletionEngine.resolveDeleteActionIcon(afterSelectSnapshots)
                if (deleteIcon == null) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "Selected the message, but the Delete icon was not found in WhatsApp's action bar.",
                        failureReason = "delete_icon_not_found",
                        target = targetBubble.text.take(80),
                        executionStatus = "failed"
                    )
                }

                val liveDeleteIcon = afterSelectMap[deleteIcon.nodeId]
                val (tappedDelete, _) = performSmartClickOnResolvedTarget(liveDeleteIcon, liveDeleteIcon, deleteIcon.bounds)
                if (!tappedDelete) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "Could not tap WhatsApp's Delete action icon.",
                        failureReason = "delete_icon_click_failed",
                        target = targetBubble.text.take(80),
                        executionStatus = "failed"
                    )
                }
                try { Thread.sleep(480L) } catch (_: InterruptedException) {}

                val dialogRoot = rootInActiveWindow ?: root
                val (dialogSnapshots, dialogMap) = captureNodeSnapshotTree(dialogRoot)
                val choice = WhatsAppDeletionEngine.resolveMessageDeleteDialogOption(dialogSnapshots, scope)
                if (choice == null) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "WhatsApp did not show the \"$scopeLabel\" option in the confirmation dialog (e.g., Delete for everyone may have expired or this is an incoming message). Aborted safely.",
                        failureReason = "delete_scope_unavailable",
                        target = targetBubble.text.take(80),
                        executionStatus = "scope_unavailable"
                    )
                }

                val liveChoice = dialogMap[choice.optionNode.nodeId]
                val liveChoiceClick = choice.clickableNode?.let { dialogMap[it.nodeId] }
                val (confirmedTap, _) = performSmartClickOnResolvedTarget(liveChoice, liveChoiceClick, choice.bounds)
                if (!confirmedTap) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "whatsapp_delete_message",
                        activePackage = activePkg,
                        message = "Found \"$scopeLabel\", but could not click it.",
                        failureReason = "delete_confirm_click_failed",
                        target = targetBubble.text.take(80),
                        executionStatus = "failed"
                    )
                }
                try { Thread.sleep(600L) } catch (_: InterruptedException) {}

                val verifyRoot = rootInActiveWindow
                val verifySnapshots = if (verifyRoot != null) captureNodeSnapshotTree(verifyRoot).first else emptyList()
                val verifiedDeleted = WhatsAppDeletionEngine.verifyMessageDeleted(verifySnapshots, targetBubble.text)

                AccessibilityActionOutcome(
                    success = true,
                    verified = verifiedDeleted,
                    actionType = "whatsapp_delete_message",
                    activePackage = activePkg,
                    message = if (verifiedDeleted) {
                        "Deleted single WhatsApp message (\"${targetBubble.text.take(60)}\") using $scopeLabel and verified removal."
                    } else {
                        "Tapped \"$scopeLabel\" ($pressMethod), but could not confirm visually that the message disappeared."
                    },
                    failureReason = if (verifiedDeleted) null else "delete_unverified",
                    target = targetBubble.text.take(60),
                    executionStatus = if (verifiedDeleted) "whatsapp_message_deleted_verified" else "whatsapp_delete_unverified",
                    data = JSONObject()
                        .put("scope", scope.wireName)
                        .put("scopeLabel", scopeLabel)
                        .put("messageText", targetBubble.text)
                )
            }
        }
    }

    /**
     * Workflow B: Safely delete ONE selected conversation from WhatsApp's Chats list.
     * - Strictly verifies WhatsApp is on the Chats list (never confuses with single-message delete).
     * - Verifies exact unambiguous chat row + exactly 1 selected row after long-press.
     * - Requires explicit `confirmed == true` before tapping final Delete Chat confirmation.
     */
    fun deleteWhatsAppConversation(
        contactName: String,
        confirmed: Boolean = false
    ): AccessibilityActionOutcome {
        val cleanName = contactName.trim()
        if (cleanName.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "whatsapp_delete_chat",
                message = "Please specify the exact WhatsApp conversation name to delete.",
                failureReason = "missing_contact_name",
                executionStatus = "missing_argument"
            )
        }
        val root = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "whatsapp_delete_chat",
            activePackage = lastForegroundPackage,
            message = "No active Android window is accessible to inspect WhatsApp.",
            failureReason = "no_active_window",
            target = cleanName,
            executionStatus = "failed"
        )
        val activePkg = root.packageName?.toString().orEmpty()
        checkScreenSafety(root, "whatsapp_delete_chat")?.let { return it }

        if (!WhatsAppAutomationValidator.isWhatsAppPackage(activePkg)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "whatsapp_delete_chat",
                activePackage = activePkg,
                message = "WhatsApp is not currently open on screen. Please open WhatsApp Chats list first.",
                failureReason = "whatsapp_not_in_foreground",
                target = cleanName,
                executionStatus = "whatsapp_not_in_foreground"
            )
        }

        val (snapshots, nodeMap) = captureNodeSnapshotTree(root)
        if (!WhatsAppDeletionEngine.isOnChatListScreen(snapshots)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "whatsapp_delete_chat",
                activePackage = activePkg,
                message = "Please navigate to the WhatsApp Chats list before deleting an entire conversation (never confuses single-message delete with chat delete).",
                failureReason = "not_on_whatsapp_chat_list",
                target = cleanName,
                executionStatus = "not_on_whatsapp_chat_list"
            )
        }

        val resolution = WhatsAppSmartContactEngine.resolveContactTarget(snapshots, cleanName, null)
        return when (resolution) {
            is WhatsAppContactResolution.NotFound -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "whatsapp_delete_chat",
                activePackage = activePkg,
                message = "Could not find visible WhatsApp conversation \"$cleanName\" on the Chats list.",
                failureReason = resolution.failureCode,
                target = cleanName,
                executionStatus = resolution.failureCode
            )
            is WhatsAppContactResolution.Ambiguous -> {
                val arr = JSONArray()
                resolution.candidates.forEachIndexed { idx, c ->
                    arr.put(JSONObject().put("index", idx + 1).put("name", c.displayName))
                }
                AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "whatsapp_delete_chat",
                    activePackage = activePkg,
                    message = "Multiple WhatsApp chats match \"$cleanName\". Please specify the exact full chat name before deleting.",
                    failureReason = "ambiguous_target",
                    target = cleanName,
                    executionStatus = "ambiguous_target",
                    data = JSONObject().put("candidates", arr)
                )
            }
            is WhatsAppContactResolution.Matched -> {
                val row = resolution.candidate
                if (!confirmed) {
                    return AccessibilityActionOutcome(
                        success = true,
                        verified = true,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Found WhatsApp conversation \"${row.displayName}\". Confirm explicitly to delete this entire chat.",
                        target = row.displayName,
                        executionStatus = "awaiting_confirmation",
                        data = JSONObject().put("contactName", row.displayName)
                    )
                }

                val liveTarget = nodeMap[row.matchNode.nodeId]
                val liveClickable = row.clickableNode?.let { nodeMap[it.nodeId] }
                val (pressed, _) = performLongPressOnTarget(liveTarget, liveClickable, row.bounds)
                if (!pressed) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Could not long-press WhatsApp chat \"${row.displayName}\".",
                        failureReason = "long_press_failed",
                        target = row.displayName,
                        executionStatus = "failed"
                    )
                }
                try { Thread.sleep(450L) } catch (_: InterruptedException) {}

                val afterSelectRoot = rootInActiveWindow ?: root
                val (afterSelectSnapshots, afterSelectMap) = captureNodeSnapshotTree(afterSelectRoot)
                if (!WhatsAppDeletionEngine.verifySingleSelectionActive(afterSelectSnapshots)) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Aborted chat deletion because WhatsApp did not confirm exactly 1 selected conversation.",
                        failureReason = "single_selection_unverified",
                        target = row.displayName,
                        executionStatus = "safety_aborted"
                    )
                }

                val deleteIcon = WhatsAppDeletionEngine.resolveDeleteActionIcon(afterSelectSnapshots)
                if (deleteIcon == null) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Delete chat icon was not visible in WhatsApp's action bar.",
                        failureReason = "delete_icon_not_found",
                        target = row.displayName,
                        executionStatus = "failed"
                    )
                }

                val liveIcon = afterSelectMap[deleteIcon.nodeId]
                val (tappedIcon, _) = performSmartClickOnResolvedTarget(liveIcon, liveIcon, deleteIcon.bounds)
                if (!tappedIcon) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Could not tap Delete chat icon in WhatsApp.",
                        failureReason = "delete_icon_click_failed",
                        target = row.displayName,
                        executionStatus = "failed"
                    )
                }
                try { Thread.sleep(480L) } catch (_: InterruptedException) {}

                val dialogRoot = rootInActiveWindow ?: root
                val (dialogSnapshots, dialogMap) = captureNodeSnapshotTree(dialogRoot)
                val confirmBtn = WhatsAppDeletionEngine.resolveChatDeleteConfirmButton(dialogSnapshots)
                if (confirmBtn == null) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = true,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Chat deletion confirmation button was not found safely. Aborted without deleting.",
                        failureReason = "delete_confirm_not_found",
                        target = row.displayName,
                        executionStatus = "safety_aborted"
                    )
                }

                val liveConfirm = dialogMap[confirmBtn.nodeId]
                val (confirmedTap, _) = performSmartClickOnResolvedTarget(liveConfirm, liveConfirm, confirmBtn.bounds)
                if (!confirmedTap) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "whatsapp_delete_chat",
                        activePackage = activePkg,
                        message = "Found Delete Chat confirmation button, but click did not succeed.",
                        failureReason = "delete_confirm_click_failed",
                        target = row.displayName,
                        executionStatus = "failed"
                    )
                }
                try { Thread.sleep(650L) } catch (_: InterruptedException) {}

                val verifyRoot = rootInActiveWindow
                val verifySnapshots = if (verifyRoot != null) captureNodeSnapshotTree(verifyRoot).first else emptyList()
                val verifiedDeleted = WhatsAppDeletionEngine.verifyChatDeleted(verifySnapshots, row.displayName)

                AccessibilityActionOutcome(
                    success = true,
                    verified = verifiedDeleted,
                    actionType = "whatsapp_delete_chat",
                    activePackage = activePkg,
                    message = if (verifiedDeleted) {
                        "Deleted WhatsApp conversation \"${row.displayName}\" and verified it is removed from the visible chat list."
                    } else {
                        "Tapped Delete Chat for \"${row.displayName}\", but could not verify removal from the chat list."
                    },
                    failureReason = if (verifiedDeleted) null else "chat_delete_unverified",
                    target = row.displayName,
                    executionStatus = if (verifiedDeleted) "whatsapp_chat_deleted_verified" else "whatsapp_delete_unverified",
                    data = JSONObject().put("contactName", row.displayName)
                )
            }
        }
    }

    // ========================================================================
    // PART 1B — INTELLIGENT VISUAL RECOGNITION & PRECISION CLICK (GEMINI VISION + LIVE ACCESSIBILITY REVALIDATION)
    // ========================================================================

    fun clickVisualTargetWithRevalidation(
        query: String,
        context: Context,
        apiKey: String
    ): AccessibilityActionOutcome {
        val cleanQuery = query.trim()
        val activePkgInitial = getActivePackageName()
        if (cleanQuery.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "click_visual_element",
                activePackage = activePkgInitial,
                message = "Please describe which button, icon, or visual element to click.",
                failureReason = "missing_target_text"
            )
        }
        if (AccessibilityGuard.isSensitiveInputHint(cleanQuery)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = activePkgInitial,
                message = "Cannot visually inspect or click password, PIN, OTP, or payment fields.",
                failureReason = "sensitive_target_blocked",
                target = cleanQuery
            )
        }

        // 1. Check screen safety BEFORE capturing any screen pixels
        val rootBefore = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "click_visual_element",
            activePackage = activePkgInitial,
            message = "No active Android window is accessible for visual clicking.",
            failureReason = "no_active_window",
            target = cleanQuery
        )
        val activePkg = rootBefore.packageName?.toString().orEmpty().ifBlank { activePkgInitial }
        checkScreenSafety(rootBefore, "click_visual_element")?.let { return it }

        if (!UiActionDeduplicator.tryAcquire(activePkg, "click_visual_element", cleanQuery)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = activePkg,
                message = "Prevented accidental duplicate visual click on \"$cleanQuery\".",
                failureReason = "duplicate_tap_prevented",
                target = cleanQuery,
                executionStatus = "duplicate_blocked"
            )
        }

        val (screenW, screenH) = try {
            val wm = context.getSystemService(Context.WINDOW_SERVICE) as? android.view.WindowManager
            if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val b = wm.currentWindowMetrics.bounds
                b.width().coerceAtLeast(360) to b.height().coerceAtLeast(640)
            } else if (wm != null) {
                val dm = android.util.DisplayMetrics()
                @Suppress("DEPRECATION")
                wm.defaultDisplay?.getRealMetrics(dm)
                dm.widthPixels.coerceAtLeast(360) to dm.heightPixels.coerceAtLeast(640)
            } else {
                val metrics = resources.displayMetrics
                metrics.widthPixels.coerceAtLeast(360) to metrics.heightPixels.coerceAtLeast(640)
            }
        } catch (_: Exception) {
            val metrics = resources.displayMetrics
            metrics.widthPixels.coerceAtLeast(360) to metrics.heightPixels.coerceAtLeast(640)
        }
        val beforeLabels = collectVisibleLabels(rootBefore, 40)
        val windowStateBeforeMs = lastWindowStateChangeMs
        val (beforeSnapshots, beforeNodeMap) = captureNodeSnapshotTree(rootBefore)

        // 2. Accessibility-first spatial & role resolution (zero screenshot, zero network, works offline!)
        val spatialPlan = VisualClickIntelligenceEngine.resolveSpatialAccessibilityTarget(
            nodes = beforeSnapshots,
            rawQuery = cleanQuery,
            screenWidth = screenW,
            screenHeight = screenH
        )
        when (spatialPlan) {
            is VisualClickPlan.BlockedSensitive -> return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = activePkg,
                message = spatialPlan.reason,
                failureReason = "sensitive_target_blocked",
                target = cleanQuery,
                executionStatus = "blocked_sensitive"
            )
            is VisualClickPlan.ClarifyAmbiguous -> {
                val arr = JSONArray()
                spatialPlan.options.forEachIndexed { idx, opt ->
                    arr.put(JSONObject().put("index", idx + 1).put("label", opt))
                }
                return AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = spatialPlan.reason,
                    failureReason = "multiple_elements",
                    target = cleanQuery,
                    executionStatus = "multiple_elements",
                    data = JSONObject().put("candidates", arr)
                )
            }
            is VisualClickPlan.ClickAccessibilityNode -> {
                val liveMatch = beforeNodeMap[spatialPlan.matchNode.nodeId]
                val liveClickable = spatialPlan.clickableAncestor?.let { beforeNodeMap[it.nodeId] }
                liveMatch?.refresh()
                liveClickable?.refresh()
                val clickStartMs = System.currentTimeMillis()
                val (clicked, method) = performSmartClickOnResolvedTarget(
                    liveMatch,
                    liveClickable,
                    spatialPlan.resolvedBounds
                )
                if (clicked) {
                    val eventObserved = waitForUiTransitionEvent(clickStartMs, maxWaitMs = 750L)
                    val afterRoot = rootInActiveWindow
                    val afterSnapshots = if (afterRoot != null) captureNodeSnapshotTree(afterRoot, 160).first else emptyList()
                    val verification = UniversalUiAutomationEngine.verifyClickOutcome(
                        beforeLabels = beforeLabels,
                        afterNodes = afterSnapshots,
                        clickedLabel = spatialPlan.label,
                        accessibilityEventObserved = eventObserved
                    )
                    return AccessibilityActionOutcome(
                        success = true,
                        verified = verification.stateChanged,
                        actionType = "click_visual_element",
                        activePackage = afterRoot?.packageName?.toString().orEmpty().ifBlank { activePkg },
                        message = verification.evidence,
                        target = spatialPlan.label,
                        executionStatus = verification.status,
                        data = JSONObject()
                            .put("method", "accessibility_spatial_$method")
                            .put("confidence", spatialPlan.confidence.toDouble())
                            .put("target", spatialPlan.label)
                            .put("stateChanged", verification.stateChanged)
                    )
                }
            }
            else -> {
                // Fall through to Gemini Vision when color/unlabeled pixel understanding is required
            }
        }

        // 3. Check unchanged-screen visual fingerprint cache before capturing or uploading any screenshot
        val screenFingerprint = VisualScreenFingerprintCache.buildScreenFingerprint(
            activePackage = activePkg,
            lastWindowStateChangeMs = lastWindowStateChangeMs,
            lastWindowContentChangeMs = lastWindowContentChangeMs,
            visibleLabels = beforeLabels
        )
        val cachedProposal = VisualScreenFingerprintCache.get(screenFingerprint, cleanQuery)

        val proposal = if (cachedProposal != null) {
            cachedProposal
        } else {
            // Require active user-authorized MediaProjection screen capture + user's BYOK Gemini API key
            if (!ScreenCaptureManager.isActive()) {
                return AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = "Screen awareness (MediaProjection) is not enabled. Enable Screen Awareness to click unlabeled visual elements.",
                    failureReason = "screen_capture_not_active",
                    target = cleanQuery,
                    executionStatus = "permission_missing"
                )
            }
            if (apiKey.isBlank()) {
                return AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = "Gemini API Key is required for visual screen recognition. Add your key in Settings.",
                    failureReason = "gemini_api_key_missing",
                    target = cleanQuery
                )
            }

            // Capture ONE on-demand screen frame
            val frame = ScreenCaptureManager.captureSingleFrameBase64(context)
            if (!frame.success || frame.base64Jpeg.isBlank()) {
                return AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = frame.error.ifBlank { "Could not capture the current screen frame for visual recognition." },
                    failureReason = "screen_capture_failed",
                    target = cleanQuery
                )
            }

            // Ask Gemini Vision (`gemini-2.5-flash`) to localize the exact visual target
            val visionResult = GeminiRepository.locateVisualTargetOnScreenBlocking(
                apiKey = apiKey,
                base64Jpeg = frame.base64Jpeg,
                userQuery = cleanQuery,
                screenWidth = screenW,
                screenHeight = screenH,
                visibleLabelsHint = beforeLabels
            )
            val rawVisionJson = when (visionResult) {
                is GeminiResult.Success -> visionResult.text
                is GeminiResult.NetworkError -> return AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = visionResult.message,
                    failureReason = "vision_network_error",
                    target = cleanQuery
                )
                is GeminiResult.GenericError -> return AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = visionResult.message,
                    failureReason = "vision_api_error",
                    target = cleanQuery
                )
            }

            VisualClickIntelligenceEngine.parseGeminiVisionTargetJson(rawVisionJson, screenW, screenH).also { parsed ->
                VisualScreenFingerprintCache.put(screenFingerprint, cleanQuery, parsed)
            }
        }

        // 5. Re-capture LIVE Accessibility tree & re-verify screen continuity + safety right before clicking
        val liveRoot = rootInActiveWindow ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = "click_visual_element",
            activePackage = activePkg,
            message = "Active screen changed before visual click could be revalidated.",
            failureReason = "no_active_window",
            target = cleanQuery
        )
        val livePkg = liveRoot.packageName?.toString().orEmpty()
        if ((livePkg.isNotBlank() && !livePkg.equals(activePkg, ignoreCase = true)) ||
            lastWindowStateChangeMs > windowStateBeforeMs
        ) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = livePkg.ifBlank { activePkg },
                message = "The active screen changed while identifying \"$cleanQuery\", so Zoni stopped safely instead of clicking a stale target.",
                failureReason = "screen_changed_during_vision",
                target = cleanQuery
            )
        }
        checkScreenSafety(liveRoot, "click_visual_element")?.let { return it }
        val (liveSnapshots, liveNodeMap) = captureNodeSnapshotTree(liveRoot)

        val plan = VisualClickIntelligenceEngine.revalidateTargetAgainstAccessibilityTree(
            query = cleanQuery,
            proposal = proposal,
            liveNodes = liveSnapshots,
            screenWidth = screenW,
            screenHeight = screenH
        )

        return when (plan) {
            is VisualClickPlan.BlockedSensitive -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = activePkg,
                message = plan.reason,
                failureReason = "sensitive_target_blocked",
                target = cleanQuery,
                executionStatus = "blocked_sensitive"
            )
            is VisualClickPlan.NotFound -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = activePkg,
                message = plan.reason,
                failureReason = "visual_target_not_found",
                target = cleanQuery
            )
            is VisualClickPlan.RefuseLowConfidence -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "click_visual_element",
                activePackage = activePkg,
                message = plan.reason,
                failureReason = "low_visual_confidence",
                target = cleanQuery,
                data = JSONObject().put("confidence", plan.confidence.toDouble())
            )
            is VisualClickPlan.ClarifyAmbiguous -> {
                val arr = JSONArray()
                plan.options.forEachIndexed { idx, opt ->
                    arr.put(JSONObject().put("index", idx + 1).put("label", opt))
                }
                AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = "click_visual_element",
                    activePackage = activePkg,
                    message = plan.reason,
                    failureReason = "multiple_elements",
                    target = cleanQuery,
                    executionStatus = "multiple_elements",
                    data = JSONObject().put("candidates", arr)
                )
            }
            is VisualClickPlan.ClickAccessibilityNode -> {
                val liveMatch = liveNodeMap[plan.matchNode.nodeId]
                val liveClickable = plan.clickableAncestor?.let { liveNodeMap[it.nodeId] }
                val clickStartMs = System.currentTimeMillis()
                val (clicked, method) = performSmartClickOnResolvedTarget(liveMatch, liveClickable, plan.resolvedBounds)
                if (!clicked) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "click_visual_element",
                        activePackage = activePkg,
                        message = "Visually located \"${plan.label}\", but Android rejected the click action.",
                        failureReason = "click_action_rejected",
                        target = plan.label
                    )
                }
                val eventObserved = waitForUiTransitionEvent(clickStartMs, maxWaitMs = 750L)
                val afterRoot = rootInActiveWindow
                val afterSnapshots = if (afterRoot != null) captureNodeSnapshotTree(afterRoot, 160).first else emptyList()
                val verification = UniversalUiAutomationEngine.verifyClickOutcome(
                    beforeLabels = beforeLabels,
                    afterNodes = afterSnapshots,
                    clickedLabel = plan.label,
                    accessibilityEventObserved = eventObserved
                )
                AccessibilityActionOutcome(
                    success = true,
                    verified = verification.stateChanged,
                    actionType = "click_visual_element",
                    activePackage = afterRoot?.packageName?.toString().orEmpty().ifBlank { activePkg },
                    message = verification.evidence,
                    target = plan.label,
                    executionStatus = verification.status,
                    data = JSONObject()
                        .put("method", "visual_revalidated_$method")
                        .put("confidence", plan.confidence.toDouble())
                        .put("target", plan.label)
                        .put("stateChanged", verification.stateChanged)
                )
            }
            is VisualClickPlan.ClickVerifiedCoordinates -> {
                val clickStartMs = System.currentTimeMillis()
                val tapped = dispatchTapGesture(plan.x.toFloat(), plan.y.toFloat())
                if (!tapped) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = "click_visual_element",
                        activePackage = activePkg,
                        message = "Located \"${plan.label}\" visually, but gesture tap could not be dispatched.",
                        failureReason = "gesture_dispatch_failed",
                        target = plan.label
                    )
                }
                val eventObserved = waitForUiTransitionEvent(clickStartMs, maxWaitMs = 750L)
                val afterRoot = rootInActiveWindow
                val afterSnapshots = if (afterRoot != null) captureNodeSnapshotTree(afterRoot, 160).first else emptyList()
                val verification = UniversalUiAutomationEngine.verifyClickOutcome(
                    beforeLabels = beforeLabels,
                    afterNodes = afterSnapshots,
                    clickedLabel = plan.label,
                    accessibilityEventObserved = eventObserved
                )
                AccessibilityActionOutcome(
                    success = true,
                    verified = verification.stateChanged,
                    actionType = "click_visual_element",
                    activePackage = afterRoot?.packageName?.toString().orEmpty().ifBlank { activePkg },
                    message = verification.evidence,
                    target = plan.label,
                    executionStatus = verification.status,
                    data = JSONObject()
                        .put("method", "visual_verified_gesture")
                        .put("confidence", plan.confidence.toDouble())
                        .put("x", plan.x)
                        .put("y", plan.y)
                        .put("target", plan.label)
                        .put("stateChanged", verification.stateChanged)
                )
            }
        }
    }

    // ========================================================================
    // PART 2A — WHATSAPP SMART CONTACT & CHAT NAME CLICK ENGINE
    // ========================================================================

    fun clickWhatsAppContact(
        contactQuery: String = "",
        ordinalIndex: Int? = null,
        searchIfMissing: Boolean = true,
        actionTypeName: String = "click_whatsapp_contact"
    ): AccessibilityActionOutcome {
        // Wait briefly if WhatsApp was just launched
        var root: AccessibilityNodeInfo? = null
        var activePkg = ""
        for (attempt in 0 until 7) {
            val candidateRoot = rootInActiveWindow
            val pkg = candidateRoot?.packageName?.toString().orEmpty()
            if (candidateRoot != null && WhatsAppAutomationValidator.isWhatsAppPackage(pkg)) {
                root = candidateRoot
                activePkg = pkg
                break
            }
            try {
                Thread.sleep(250L)
            } catch (_: InterruptedException) {
                break
            }
        }

        val waRoot = root ?: return AccessibilityActionOutcome(
            success = false,
            verified = false,
            actionType = actionTypeName,
            activePackage = getActivePackageName(),
            message = "WhatsApp is not currently open on screen. Please open WhatsApp first.",
            failureReason = "whatsapp_not_in_foreground",
            target = contactQuery.ifBlank { ordinalIndex?.let { "contact #$it" } ?: "" },
            executionStatus = "whatsapp_not_in_foreground"
        )

        checkScreenSafety(waRoot, actionTypeName)?.let { return it }

        val cleanQuery = contactQuery.trim()
        var (snapshots, nodeMap) = captureNodeSnapshotTree(waRoot)
        var resolution = WhatsAppSmartContactEngine.resolveContactTarget(snapshots, cleanQuery, ordinalIndex)

        // If contact name is not immediately visible on main chat list and searchIfMissing=true, use WhatsApp's own visible Search field cleanly
        if (resolution is WhatsAppContactResolution.NotFound && searchIfMissing && cleanQuery.isNotBlank()) {
            val searchOpened = openWhatsAppInAppSearch(waRoot, MultilingualNameMatcher.cleanPersonQuery(cleanQuery))
            if (searchOpened) {
                try {
                    Thread.sleep(550L)
                } catch (_: InterruptedException) {
                    // ignore
                }
                val refreshedRoot = rootInActiveWindow ?: waRoot
                val refreshedTree = captureNodeSnapshotTree(refreshedRoot)
                snapshots = refreshedTree.first
                nodeMap = refreshedTree.second
                resolution = WhatsAppSmartContactEngine.resolveContactTarget(snapshots, cleanQuery, ordinalIndex)
            }
        }

        return when (resolution) {
            is WhatsAppContactResolution.NotFound -> AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = actionTypeName,
                activePackage = activePkg,
                message = resolution.reason,
                failureReason = resolution.failureCode,
                target = cleanQuery.ifBlank { ordinalIndex?.toString().orEmpty() },
                executionStatus = resolution.failureCode
            )
            is WhatsAppContactResolution.Ambiguous -> {
                val arr = JSONArray()
                resolution.candidates.forEach { c ->
                    arr.put(JSONObject().put("name", c.displayName).put("phone", ""))
                }
                AccessibilityActionOutcome(
                    success = false,
                    verified = true,
                    actionType = actionTypeName,
                    activePackage = activePkg,
                    message = "Multiple visible WhatsApp contacts match \"${resolution.query}\". Please choose which contact to open.",
                    failureReason = "multiple_contacts",
                    target = resolution.query,
                    executionStatus = "multiple_contacts",
                    data = JSONObject()
                        .put("query", resolution.query)
                        .put("recipient", resolution.query)
                        .put("candidates", arr)
                )
            }
            is WhatsAppContactResolution.Matched -> {
                val cand = resolution.candidate
                val liveNameNode = nodeMap[cand.nameNode.nodeId]
                val liveClickable = cand.clickableNode?.let { nodeMap[it.nodeId] }
                val preClickMs = System.currentTimeMillis()

                val (clicked, method) = performSmartClickOnResolvedTarget(liveNameNode, liveClickable, cand.bounds)
                if (!clicked) {
                    return AccessibilityActionOutcome(
                        success = false,
                        verified = false,
                        actionType = actionTypeName,
                        activePackage = activePkg,
                        message = "Found WhatsApp contact \"${cand.displayName}\", but could not click it safely.",
                        failureReason = "contact_click_rejected",
                        target = cand.displayName,
                        executionStatus = "failed"
                    )
                }

                waitForUiTransitionEvent(preClickMs, 950L)
                val postRoot = rootInActiveWindow
                val postPkg = postRoot?.packageName?.toString().orEmpty().ifBlank { activePkg }
                val postSnapshots = if (postRoot != null) captureNodeSnapshotTree(postRoot).first else emptyList()
                val chatOpened = WhatsAppSmartContactEngine.verifyConversationOpened(
                    afterNodes = postSnapshots,
                    expectedName = cand.displayName,
                    expectedPhone = "",
                    activePackage = postPkg
                )

                AccessibilityActionOutcome(
                    success = true,
                    verified = chatOpened,
                    actionType = actionTypeName,
                    activePackage = postPkg,
                    message = if (chatOpened) {
                        "Clicked \"${cand.displayName}\" in WhatsApp via $method and verified the conversation opened."
                    } else {
                        "Clicked \"${cand.displayName}\" in WhatsApp via $method, but could not verify the conversation header opened."
                    },
                    failureReason = if (chatOpened) null else "conversation_open_unverified",
                    target = cand.displayName,
                    executionStatus = if (chatOpened) "whatsapp_contact_opened" else "whatsapp_click_unverified",
                    data = JSONObject()
                        .put("contactName", cand.displayName)
                        .put("target", cand.displayName)
                        .put("method", method)
                        .put("conversationVerified", chatOpened)
                )
            }
        }
    }

    private fun openWhatsAppInAppSearch(root: AccessibilityNodeInfo, query: String): Boolean {
        val searchNode = findBestSemanticNode(root, "Search")
            ?: findBestSemanticNode(root, "Ask Meta AI or Search")
            ?: findBestSemanticNode(root, "খুঁজুন")
            ?: return false

        val rect = Rect()
        searchNode.getBoundsInScreen(rect)
        val (clicked, _) = performSmartClickOnResolvedTarget(
            searchNode,
            null,
            AccessibleRect(rect.left, rect.top, rect.right, rect.bottom)
        )
        if (!clicked) return false

        try {
            Thread.sleep(320L)
        } catch (_: InterruptedException) {
            // ignore
        }
        val activeRoot = rootInActiveWindow ?: root
        val searchInput = findEditableNode(activeRoot, "Search") ?: return false
        if (searchInput.isPassword) return false
        searchInput.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, query)
        }
        return searchInput.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    private fun findEditableNode(root: AccessibilityNodeInfo, targetHint: String): AccessibilityNodeInfo? {
        val hintQuery = targetHint.trim().lowercase()
        var fallbackEditable: AccessibilityNodeInfo? = null

        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.isPassword) return null
            if (node.isEditable && node.isVisibleToUser && node.isEnabled) {
                val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    node.hintText?.toString()?.lowercase().orEmpty()
                } else {
                    ""
                }
                val text = node.text?.toString()?.lowercase().orEmpty()
                val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
                val vid = node.viewIdResourceName?.lowercase().orEmpty()
                if (AccessibilityGuard.isSensitiveInputHint(hint) ||
                    AccessibilityGuard.isSensitiveInputHint(desc) ||
                    AccessibilityGuard.isSensitiveInputHint(vid)
                ) {
                    return null
                }
                if (hintQuery.isNotEmpty() &&
                    (hint.contains(hintQuery) || text.contains(hintQuery) || desc.contains(hintQuery) || vid.contains(hintQuery))
                ) {
                    return node
                }
                if (fallbackEditable == null) {
                    fallbackEditable = node
                }
            }
            for (i in 0 until node.childCount) {
                val found = search(node.getChild(i))
                if (found != null) return found
            }
            return null
        }

        return search(root) ?: fallbackEditable
    }

    // ========================================================================
    // PART 2B — TYPE WHATSAPP MESSAGE ONLY (NEVER CLICKS SEND!)
    // ========================================================================

    fun typeWhatsAppMessageOnly(
        expectedRecipient: String,
        messageText: String
    ): AccessibilityActionOutcome {
        val cleanMsg = messageText.trim()
        if (cleanMsg.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "type_whatsapp_message",
                activePackage = getActivePackageName(),
                message = "No message text was provided to type into WhatsApp.",
                failureReason = "empty_message",
                target = expectedRecipient,
                executionStatus = "missing_message"
            )
        }

        val root = rootInActiveWindow
        val activePkg = root?.packageName?.toString().orEmpty()
        if (root == null || !WhatsAppAutomationValidator.isWhatsAppPackage(activePkg)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "type_whatsapp_message",
                activePackage = activePkg,
                message = "WhatsApp conversation must be open on screen to type your message.",
                failureReason = "whatsapp_not_in_foreground",
                target = expectedRecipient,
                executionStatus = "whatsapp_not_in_foreground"
            )
        }
        checkScreenSafety(root, "type_whatsapp_message")?.let { return it }

        if (expectedRecipient.isNotBlank()) {
            val labels = collectVisibleLabels(root, 40)
            val matched = WhatsAppAutomationValidator.matchesExpectedRecipient(labels, expectedRecipient, "") ||
                labels.take(12).any { MultilingualNameMatcher.matchesQuery(it, expectedRecipient) }
            if (!matched) {
                return AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = "type_whatsapp_message",
                    activePackage = activePkg,
                    message = "Active WhatsApp conversation header does not match \"$expectedRecipient\". Stopped before typing.",
                    failureReason = "recipient_verification_failed",
                    target = expectedRecipient,
                    executionStatus = "recipient_verification_failed"
                )
            }
        }

        val composer = findWhatsAppComposerNode(root)
        if (composer == null || composer.isPassword) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "type_whatsapp_message",
                activePackage = activePkg,
                message = "Could not locate the visible WhatsApp message composer.",
                failureReason = "composer_not_found",
                target = expectedRecipient,
                executionStatus = "composer_not_found"
            )
        }

        composer.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanMsg)
        }
        val setOk = composer.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        try {
            Thread.sleep(220L)
        } catch (_: InterruptedException) {
            // ignore
        }
        composer.refresh()
        val refreshedText = (findWhatsAppComposerNode(rootInActiveWindow ?: root) ?: composer).text?.toString()?.trim().orEmpty()
        val verified = setOk && WhatsAppAutomationValidator.composerMatchesApprovedMessage(refreshedText, cleanMsg)

        return AccessibilityActionOutcome(
            success = verified,
            verified = verified,
            actionType = "type_whatsapp_message",
            activePackage = activePkg,
            message = if (verified) {
                "Typed your exact message in WhatsApp composer (did NOT tap Send because only typing was requested)."
            } else {
                "Could not verify the exact message text in the WhatsApp composer."
            },
            failureReason = if (verified) null else "composer_verification_failed",
            target = expectedRecipient,
            executionStatus = if (verified) "whatsapp_message_typed_not_sent" else "failed",
            data = JSONObject()
                .put("contactName", expectedRecipient)
                .put("messageText", cleanMsg)
                .put("sent", false)
        )
    }

    // ========================================================================
    // PART 2C & 2D — FIXED WHATSAPP SEND BUTTON RESOLVER + POST-SEND VERIFIER
    // ========================================================================

    fun sendApprovedWhatsAppMessage(
        expectedRecipient: String,
        expectedPhone: String,
        expectedMessage: String,
        pendingActionId: String
    ): AccessibilityActionOutcome {
        val cleanMsg = expectedMessage.trim()
        if (cleanMsg.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = getActivePackageName(),
                message = "Cannot send an empty WhatsApp message.",
                failureReason = "empty_message",
                target = expectedRecipient,
                executionStatus = "empty_message"
            )
        }

        if (!WhatsAppSendDeduplicator.tryAcquire(pendingActionId)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "send_whatsapp_message",
                activePackage = getActivePackageName(),
                message = "Duplicate send prevented: this WhatsApp message was already processed.",
                failureReason = "duplicate_send_prevented",
                target = expectedRecipient,
                executionStatus = "duplicate_blocked"
            )
        }

        // 1. Wait up to ~3.0s for WhatsApp conversation window to enter foreground
        var root: AccessibilityNodeInfo? = null
        var activePkg = ""
        for (attempt in 0 until 10) {
            val candidateRoot = rootInActiveWindow
            val pkg = candidateRoot?.packageName?.toString().orEmpty()
            if (candidateRoot != null && WhatsAppAutomationValidator.isWhatsAppPackage(pkg)) {
                root = candidateRoot
                activePkg = pkg
                break
            }
            try {
                Thread.sleep(300L)
            } catch (_: InterruptedException) {
                break
            }
        }

        val waRoot = root ?: run {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = getActivePackageName(),
                message = "WhatsApp did not reach the foreground in time. Your draft is open — please tap Send manually.",
                failureReason = "whatsapp_window_not_ready",
                target = expectedRecipient,
                executionStatus = "whatsapp_window_not_ready"
            )
        }

        checkScreenSafety(waRoot, "send_whatsapp_message")?.let { blocked ->
            WhatsAppSendDeduplicator.release(pendingActionId)
            return blocked
        }

        // 2. Verify conversation header matches expected recipient name/transliteration or phone
        val visibleLabels = collectVisibleLabels(waRoot, 45)
        val recipientVerified = (expectedRecipient.isBlank() && expectedPhone.isBlank()) ||
            WhatsAppAutomationValidator.matchesExpectedRecipient(
                visibleLabels = visibleLabels,
                expectedRecipient = expectedRecipient,
                expectedPhone = expectedPhone
            ) ||
            (expectedRecipient.isNotBlank() && visibleLabels.take(14).any {
                MultilingualNameMatcher.matchesQuery(it, expectedRecipient)
            })
        if (!recipientVerified) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = activePkg,
                message = "Could not verify the active WhatsApp conversation header matches \"$expectedRecipient\". Stopped before tapping Send for your safety.",
                failureReason = "recipient_verification_failed",
                target = expectedRecipient,
                executionStatus = "recipient_verification_failed"
            )
        }

        // 3. Locate WhatsApp composer and guarantee it contains EXACTLY the user's message
        var composerNode: AccessibilityNodeInfo? = null
        for (attempt in 0 until 5) {
            val liveRoot = rootInActiveWindow ?: waRoot
            composerNode = findWhatsAppComposerNode(liveRoot)
            if (composerNode != null) break
            try {
                Thread.sleep(220L)
            } catch (_: InterruptedException) {
                break
            }
        }

        if (composerNode == null || composerNode.isPassword) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = activePkg,
                message = "Could not locate the WhatsApp message composer safely. Please verify and tap Send manually.",
                failureReason = "composer_not_found",
                target = expectedRecipient,
                executionStatus = "composer_not_found"
            )
        }

        val existingComposerText = composerNode.text?.toString()?.trim().orEmpty()
        if (!WhatsAppAutomationValidator.composerMatchesApprovedMessage(existingComposerText, cleanMsg)) {
            composerNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            composerNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanMsg)
            }
            val setOk = composerNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            if (!setOk) {
                WhatsAppSendDeduplicator.release(pendingActionId)
                return AccessibilityActionOutcome(
                    success = false,
                    verified = false,
                    actionType = "send_whatsapp_message",
                    activePackage = activePkg,
                    message = "Could not enter the exact message in the WhatsApp composer. Stopped before tapping Send.",
                    failureReason = "composer_set_text_failed",
                    target = expectedRecipient,
                    executionStatus = "composer_set_text_failed"
                )
            }
            try {
                Thread.sleep(260L)
            } catch (_: InterruptedException) {
                // ignore
            }
        }

        // Verify exact message text appears in composer before looking for Send button
        composerNode.refresh()
        val postTypeRoot = rootInActiveWindow ?: waRoot
        val refreshedComposer = findWhatsAppComposerNode(postTypeRoot) ?: composerNode
        val verifiedComposerText = refreshedComposer.text?.toString()?.trim().orEmpty()
        if (!WhatsAppAutomationValidator.composerMatchesApprovedMessage(verifiedComposerText, cleanMsg)) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = activePkg,
                message = "WhatsApp composer text did not match your exact message. Stopped before tapping Send.",
                failureReason = "composer_verification_failed",
                target = expectedRecipient,
                executionStatus = "composer_verification_failed"
            )
        }

        // 4. Dedicated WhatsApp Send Button Resolver with event-aware retry loop
        //    Handles WhatsApp's mic->Send icon swap lag after ACTION_SET_TEXT or wa.me prefill.
        val composerRawRect = Rect()
        refreshedComposer.getBoundsInScreen(composerRawRect)
        val composerBounds = AccessibleRect(
            composerRawRect.left,
            composerRawRect.top,
            composerRawRect.right,
            composerRawRect.bottom
        )

        var resolvedSendMatch: WhatsAppSendButtonMatch? = null
        var resolvedNodeMap: Map<Int, AccessibilityNodeInfo> = emptyMap()

        for (poll in 0 until 8) {
            val currentRoot = rootInActiveWindow ?: postTypeRoot
            val (snapList, snapNodeMap) = captureNodeSnapshotTree(currentRoot)
            val match = WhatsAppSendButtonResolver.resolveSendButton(snapList, composerBounds)
            if (match != null) {
                resolvedSendMatch = match
                resolvedNodeMap = snapNodeMap
                break
            }
            // On poll 2, refocus composer and re-set the exact text once to trigger WhatsApp's TextWatcher mic->Send swap
            if (poll == 2) {
                val cNode = findWhatsAppComposerNode(currentRoot)
                if (cNode != null && !cNode.isPassword) {
                    cNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                    val reArgs = Bundle().apply {
                        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanMsg)
                    }
                    cNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, reArgs)
                }
            }
            try {
                Thread.sleep(190L)
            } catch (_: InterruptedException) {
                break
            }
        }

        val sendMatch = resolvedSendMatch ?: run {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = activePkg,
                message = "Your exact message is in the WhatsApp composer, but the visible Send button could not be reliably identified (stopped safely rather than guessing coordinates).",
                failureReason = "send_button_not_found",
                target = expectedRecipient,
                executionStatus = "send_button_not_found"
            )
        }

        // 5. Execute Send via ACTION_CLICK -> clickable parent -> bounded gesture ONLY on verified Send bounds
        val liveSendBtn = resolvedNodeMap[sendMatch.buttonNode.nodeId]
        val liveClickableSend = sendMatch.clickableNode?.let { resolvedNodeMap[it.nodeId] }
        val preSendMs = System.currentTimeMillis()
        val (clicked, clickMethod) = performSmartClickOnResolvedTarget(
            targetNode = liveSendBtn,
            clickableAncestor = liveClickableSend,
            verifiedBounds = sendMatch.bounds
        )

        if (!clicked) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                activePackage = activePkg,
                message = "Found the WhatsApp Send button (${sendMatch.matchedBy}), but the click could not be executed. Please tap Send manually.",
                failureReason = "send_click_rejected",
                target = expectedRecipient,
                executionStatus = "send_click_rejected"
            )
        }

        // 6. Observe Accessibility events & verify outgoing message state honestly (pending / sent / delivered / unverified)
        waitForUiTransitionEvent(preSendMs, 950L)
        val verification = inspectActiveWhatsAppSendState(cleanMsg)

        // Note: Do NOT release deduplicator when click was dispatched to prevent uncertain duplicate sends!
        return AccessibilityActionOutcome(
            success = verification.verified,
            verified = verification.verified,
            actionType = "send_whatsapp_message",
            activePackage = activePkg,
            message = if (verification.verified) {
                "WhatsApp message sent to $expectedRecipient via $clickMethod (${sendMatch.matchedBy}). ${verification.evidence}"
            } else {
                "Clicked WhatsApp Send for $expectedRecipient via $clickMethod, but sending could not be verified: ${verification.evidence}"
            },
            failureReason = if (verification.verified) null else "send_verification_failed",
            target = expectedRecipient,
            executionStatus = verification.state.statusCode,
            data = JSONObject()
                .put("contactName", expectedRecipient)
                .put("phoneNumber", expectedPhone)
                .put("messageText", cleanMsg)
                .put("method", clickMethod)
                .put("sendButtonSignals", sendMatch.matchedBy)
                .put("deliveryState", verification.state.name.lowercase())
                .put("sentVerified", verification.verified)
                .put("deliveryVerified", verification.state == WhatsAppDeliveryState.DELIVERED)
                .put("readVerified", false)
                .put("evidence", verification.evidence)
        )
    }

    private fun inspectActiveWhatsAppSendState(expectedMessage: String): WhatsAppSendVerificationReport {
        val postRoot = rootInActiveWindow ?: return WhatsAppSendVerificationReport(
            verified = false,
            state = WhatsAppDeliveryState.UNVERIFIED,
            bubbleVisible = false,
            composerCleared = false,
            evidence = "No active WhatsApp window available for post-send verification."
        )
        val postSnapshots = captureNodeSnapshotTree(postRoot).first
        val postComposer = findWhatsAppComposerNode(postRoot)?.text?.toString().orEmpty()
        return WhatsAppSendButtonResolver.verifyPostSendState(
            afterNodes = postSnapshots,
            composerText = postComposer,
            expectedMessage = expectedMessage
        )
    }

    fun verifyWhatsAppSendState(
        expectedRecipient: String,
        expectedMessage: String
    ): AccessibilityActionOutcome {
        val root = rootInActiveWindow
        val activePkg = root?.packageName?.toString().orEmpty()
        if (root == null || !WhatsAppAutomationValidator.isWhatsAppPackage(activePkg)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "verify_whatsapp_send",
                activePackage = activePkg,
                message = "WhatsApp is not currently visible on screen to verify message status.",
                failureReason = "whatsapp_not_in_foreground",
                target = expectedRecipient,
                executionStatus = "whatsapp_not_in_foreground"
            )
        }
        checkScreenSafety(root, "verify_whatsapp_send")?.let { return it }

        val report = inspectActiveWhatsAppSendState(expectedMessage)
        return AccessibilityActionOutcome(
            success = report.verified,
            verified = report.verified,
            actionType = "verify_whatsapp_send",
            activePackage = activePkg,
            message = report.evidence,
            failureReason = if (report.verified) null else "send_verification_failed",
            target = expectedRecipient,
            executionStatus = report.state.statusCode,
            data = JSONObject()
                .put("contactName", expectedRecipient)
                .put("messageText", expectedMessage)
                .put("deliveryState", report.state.name.lowercase())
                .put("bubbleVisible", report.bubbleVisible)
                .put("composerCleared", report.composerCleared)
                .put("deliveryVerified", report.state == WhatsAppDeliveryState.DELIVERED)
                .put("readVerified", false)
        )
    }

    /**
     * Controlled Generic App Chat Automation for explicitly supported accessible messaging apps
     * (Telegram, Instagram, Messenger) ONLY invoked AFTER explicit user approval.
     */
    fun sendApprovedAppChatMessage(
        appName: String,
        expectedRecipient: String,
        expectedMessage: String,
        pendingActionId: String
    ): AccessibilityActionOutcome {
        val adapter = AppChatAdapterRegistry.findAdapter(appName)
            ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = getActivePackageName(),
                message = "Automated chat sending is not supported for \"$appName\".",
                failureReason = "unsupported_chat_app"
            )

        val cleanMsg = expectedMessage.trim()
        if (cleanMsg.isEmpty()) {
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = getActivePackageName(),
                message = "Cannot send an empty message in ${adapter.appName}.",
                failureReason = "empty_message"
            )
        }

        if (!WhatsAppSendDeduplicator.tryAcquire(pendingActionId)) {
            return AccessibilityActionOutcome(
                success = false,
                verified = true,
                actionType = "app_chat_send_approved",
                activePackage = getActivePackageName(),
                message = "Duplicate send prevented: this approved ${adapter.appName} message was already processed.",
                failureReason = "duplicate_send_prevented"
            )
        }

        // Wait briefly for target messaging app to reach foreground
        var root: AccessibilityNodeInfo? = null
        var activePkg = ""
        for (attempt in 0 until 8) {
            val candidateRoot = rootInActiveWindow
            val pkg = candidateRoot?.packageName?.toString().orEmpty()
            if (candidateRoot != null && adapter.matchesPackage(pkg)) {
                root = candidateRoot
                activePkg = pkg
                break
            }
            try {
                Thread.sleep(300L)
            } catch (_: InterruptedException) {
                break
            }
        }

        val appRoot = root ?: run {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = getActivePackageName(),
                message = "${adapter.appName} did not reach the foreground in time. Please send your message manually.",
                failureReason = "target_app_not_in_foreground"
            )
        }

        checkScreenSafety(appRoot, "app_chat_send_approved")?.let { blocked ->
            WhatsAppSendDeduplicator.release(pendingActionId)
            return blocked
        }

        // Verify expected recipient appears in visible screen labels if recipient is specified
        val visibleLabels = collectVisibleLabels(appRoot, 45)
        if (expectedRecipient.isNotBlank() && !WhatsAppAutomationValidator.matchesExpectedRecipient(visibleLabels, expectedRecipient, "")) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = activePkg,
                message = "Opened ${adapter.appName}, but could not verify active chat matches \"$expectedRecipient\". Open their chat and tap Send manually.",
                failureReason = "recipient_verification_failed"
            )
        }

        val composer = findComposerForAdapter(appRoot, adapter)
        if (composer == null || composer.isPassword) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = activePkg,
                message = "Opened ${adapter.appName}, but no visible chat composer was detected. Open the chat and send manually.",
                failureReason = "composer_not_found"
            )
        }

        composer.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val setArgs = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanMsg)
        }
        val setOk = composer.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, setArgs)
        if (!setOk) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = activePkg,
                message = "Could not enter text into ${adapter.appName} composer. Please type and send manually.",
                failureReason = "composer_set_text_failed"
            )
        }
        try {
            Thread.sleep(220L)
        } catch (_: InterruptedException) {
            // ignore
        }

        composer.refresh()
        val refreshedRoot = rootInActiveWindow ?: appRoot
        val refreshedComposer = findComposerForAdapter(refreshedRoot, adapter) ?: composer
        val currentText = refreshedComposer.text?.toString()?.trim().orEmpty()
        if (!WhatsAppAutomationValidator.composerMatchesApprovedMessage(currentText, cleanMsg)) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = activePkg,
                message = "${adapter.appName} composer text could not be verified against your approved message. Please review and send manually.",
                failureReason = "composer_verification_failed"
            )
        }

        val sendBtn = findSendButtonForAdapter(refreshedRoot, adapter)
        if (sendBtn == null) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = activePkg,
                message = "Entered your approved message in ${adapter.appName}, but the Send button was not found. Please tap Send manually.",
                failureReason = "send_button_not_found"
            )
        }

        var clicked = sendBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        var clickMethod = "semantic_send_click"
        if (!clicked) {
            val rect = Rect()
            sendBtn.getBoundsInScreen(rect)
            if (!rect.isEmpty && rect.centerX() > 0 && rect.centerY() > 0) {
                clicked = dispatchTapGesture(rect.centerX().toFloat(), rect.centerY().toFloat())
                clickMethod = "bounded_send_gesture"
            }
        }

        if (!clicked) {
            WhatsAppSendDeduplicator.release(pendingActionId)
            return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                activePackage = activePkg,
                message = "Could not trigger Send in ${adapter.appName}. Please tap Send manually.",
                failureReason = "send_click_rejected"
            )
        }

        try {
            Thread.sleep(450L)
        } catch (_: InterruptedException) {
            // ignore
        }
        val postRoot = rootInActiveWindow
        val postLabels = if (postRoot != null) collectVisibleLabels(postRoot, 60) else emptyList()
        val postComposer = if (postRoot != null) findComposerForAdapter(postRoot, adapter)?.text?.toString().orEmpty() else ""
        val sentVerified = WhatsAppAutomationValidator.verifyOutgoingMessageVisible(postLabels, postComposer, cleanMsg)

        return AccessibilityActionOutcome(
            success = true,
            verified = sentVerified,
            actionType = "app_chat_send_approved",
            activePackage = activePkg,
            message = if (sentVerified) {
                "Send clicked and verified in ${adapter.appName} for $expectedRecipient."
            } else {
                "Triggered Send in ${adapter.appName} for $expectedRecipient, please verify delivery in the app."
            },
            data = JSONObject()
                .put("appName", adapter.appName)
                .put("packageName", activePkg)
                .put("contactName", expectedRecipient)
                .put("method", clickMethod)
                .put("sentVerified", sentVerified)
                .put("deliveryVerified", false)
                .put("readVerified", false)
        )
    }

    private fun findComposerForAdapter(root: AccessibilityNodeInfo, adapter: SupportedAppChatAdapter): AccessibilityNodeInfo? {
        var fallbackEditable: AccessibilityNodeInfo? = null
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.isPassword) return null
            if (node.isEditable && node.isVisibleToUser) {
                val vid = node.viewIdResourceName?.lowercase().orEmpty()
                val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString()?.lowercase().orEmpty() else ""
                if (AccessibilityGuard.isSensitiveInputHint(hint)) return null
                if (adapter.composerIdHints.any { vid.contains(it) || hint.contains(it) }) {
                    return node
                }
                if (fallbackEditable == null) fallbackEditable = node
            }
            for (i in 0 until node.childCount) {
                val found = search(node.getChild(i))
                if (found != null) return found
            }
            return null
        }
        return search(root) ?: fallbackEditable
    }

    private fun findSendButtonForAdapter(root: AccessibilityNodeInfo, adapter: SupportedAppChatAdapter): AccessibilityNodeInfo? {
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.isPassword) return null
            if (adapter.matchesSendButton(
                    viewId = node.viewIdResourceName,
                    contentDescription = node.contentDescription?.toString(),
                    text = node.text?.toString(),
                    isEnabled = node.isEnabled,
                    isVisible = node.isVisibleToUser
                )
            ) {
                var target: AccessibilityNodeInfo? = node
                while (target != null && !target.isClickable) {
                    target = target.parent
                }
                return target ?: node
            }
            for (i in 0 until node.childCount) {
                val found = search(node.getChild(i))
                if (found != null) return found
            }
            return null
        }
        return search(root)
    }

    private fun findWhatsAppComposerNode(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var fallbackEditable: AccessibilityNodeInfo? = null
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.isPassword) return null
            val vid = node.viewIdResourceName?.lowercase().orEmpty()
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString()?.lowercase().orEmpty() else ""
            if (node.isEditable && node.isVisibleToUser && !AccessibilityGuard.isSensitiveInputHint(hint)) {
                if (vid.endsWith(":id/entry") || vid.contains("message") || vid.contains("compose") ||
                    hint.contains("message") || hint.contains("মেসেজ") || hint.contains("संदेश")
                ) {
                    return node
                }
                if (fallbackEditable == null && !vid.contains("search")) {
                    fallbackEditable = node
                }
            }
            for (i in 0 until node.childCount) {
                val found = search(node.getChild(i))
                if (found != null) return found
            }
            return null
        }
        return search(root) ?: fallbackEditable
    }

    private fun findWhatsAppSendButton(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.isPassword) return null
            val isSend = WhatsAppAutomationValidator.isSendButtonNode(
                viewId = node.viewIdResourceName,
                contentDescription = node.contentDescription?.toString(),
                text = node.text?.toString(),
                isEnabled = node.isEnabled,
                isVisible = node.isVisibleToUser
            )
            if (isSend) {
                var target: AccessibilityNodeInfo? = node
                while (target != null && !target.isClickable) {
                    target = target.parent
                }
                return target ?: node
            }
            for (i in 0 until node.childCount) {
                val found = search(node.getChild(i))
                if (found != null) return found
            }
            return null
        }
        return search(root)
    }

    // Legacy boolean helpers preserved for full backward compatibility
    fun clickNodeByText(targetText: String): Boolean = tapElementByTextDetailed(targetText).success
    fun scrollScreen(direction: String): Boolean = scrollScreenDetailed(direction).success
    fun enterTextIntoField(targetHint: String, text: String): Boolean = enterTextDetailed(targetHint, text).success
    fun dumpVisibleScreenText(maxItems: Int = 80): String {
        val outcome = readVisibleScreenDetailed(maxItems)
        return outcome.data?.optString("visibleText", "").orEmpty()
    }

    companion object {
        @Volatile
        var instance: ZoniAccessibilityService? = null
            private set

        @Volatile
        private var lastForegroundPackage: String = ""

        @Volatile
        private var lastEventTimestampMs: Long = 0L

        @Volatile
        private var lastEventType: Int = 0

        @Volatile
        private var lastWindowStateChangeMs: Long = 0L

        @Volatile
        private var lastWindowContentChangeMs: Long = 0L

        fun isConnected(): Boolean = instance != null

        /**
         * Checks whether the currently visible screen belongs to a protected banking/payment/auth app
         * or contains sensitive password/OTP/card content so screen capture is strictly blocked.
         */
        fun isCurrentScreenProtected(): Pair<Boolean, String> {
            val svc = instance ?: return Pair(false, "")
            val root = try {
                svc.rootInActiveWindow
            } catch (_: Exception) {
                null
            }
            val blocked = svc.checkScreenSafety(root, "screen_capture_guard")
            return if (blocked != null) {
                Pair(true, blocked.message)
            } else {
                Pair(false, "")
            }
        }

        fun getVisibleScreenText(maxItems: Int = 80): String =
            instance?.dumpVisibleScreenText(maxItems).orEmpty()

        fun readVisibleScreenDetailedJson(maxItems: Int = 80): String {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "read_visible_screen",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings.",
                failureReason = "accessibility_service_disabled"
            ).toJson()
            return svc.readVisibleScreenDetailed(maxItems).toJson()
        }

        fun performScroll(direction: String): Boolean =
            instance?.scrollScreen(direction) ?: false

        fun enterText(targetHint: String, text: String): Boolean =
            instance?.enterTextIntoField(targetHint, text) ?: false

        fun executeVerifiedWorkflowJson(stepsJson: String): String {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "verified_workflow",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings.",
                failureReason = "accessibility_service_disabled"
            ).toJson()
            return svc.executeVerifiedWorkflow(stepsJson).toJson()
        }

        fun clickYouTubeVideo(
            index: Int? = null,
            targetHint: String = "",
            titleQuery: String = "",
            actionTypeName: String = "click_youtube_video"
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = actionTypeName,
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings to click YouTube videos.",
                failureReason = "accessibility_service_disabled",
                target = titleQuery.ifBlank { targetHint },
                executionStatus = "permission_missing"
            )
            return svc.clickYouTubeVideo(index, targetHint, titleQuery, actionTypeName)
        }

        fun clickVisibleElementAdvanced(targetText: String, index: Int? = null): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "click_visible_element",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings.",
                failureReason = "accessibility_service_disabled",
                target = targetText,
                executionStatus = "permission_missing"
            )
            return svc.clickVisibleElementAdvanced(targetText, index)
        }

        fun clickVisualTargetWithRevalidation(
            query: String,
            context: Context,
            apiKey: String
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "click_visual_element",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings.",
                failureReason = "accessibility_service_disabled",
                target = query,
                executionStatus = "permission_missing"
            )
            return svc.clickVisualTargetWithRevalidation(query, context, apiKey)
        }

        fun clickWhatsAppContact(
            contactQuery: String = "",
            ordinalIndex: Int? = null,
            searchIfMissing: Boolean = true,
            actionTypeName: String = "click_whatsapp_contact"
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = actionTypeName,
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings to click contacts in WhatsApp.",
                failureReason = "accessibility_service_disabled",
                target = contactQuery,
                executionStatus = "permission_missing"
            )
            return svc.clickWhatsAppContact(contactQuery, ordinalIndex, searchIfMissing, actionTypeName)
        }

        fun typeWhatsAppMessageOnly(expectedRecipient: String, messageText: String): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "type_whatsapp_message",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings to type messages in WhatsApp.",
                failureReason = "accessibility_service_disabled",
                target = expectedRecipient,
                executionStatus = "permission_missing"
            )
            return svc.typeWhatsAppMessageOnly(expectedRecipient, messageText)
        }

        fun verifyWhatsAppSendState(expectedRecipient: String, expectedMessage: String): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "verify_whatsapp_send",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings to verify WhatsApp sending.",
                failureReason = "accessibility_service_disabled",
                target = expectedRecipient,
                executionStatus = "permission_missing"
            )
            return svc.verifyWhatsAppSendState(expectedRecipient, expectedMessage)
        }

        fun sendApprovedWhatsAppMessage(
            expectedRecipient: String,
            expectedPhone: String,
            expectedMessage: String,
            pendingActionId: String
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "send_whatsapp_message",
                message = "Zoni Accessibility Service is not enabled. WhatsApp draft is open — please tap Send manually.",
                failureReason = "accessibility_service_disabled",
                target = expectedRecipient,
                executionStatus = "permission_missing"
            )
            return svc.sendApprovedWhatsAppMessage(
                expectedRecipient = expectedRecipient,
                expectedPhone = expectedPhone,
                expectedMessage = expectedMessage,
                pendingActionId = pendingActionId
            )
        }

        fun deleteSingleWhatsAppMessage(
            messageQuery: String = "",
            selectLastMessage: Boolean = false,
            scope: WhatsAppDeleteScope = WhatsAppDeleteScope.DELETE_FOR_ME,
            confirmed: Boolean = false
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "whatsapp_delete_message",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings to manage WhatsApp messages.",
                failureReason = "accessibility_service_disabled",
                target = messageQuery,
                executionStatus = "permission_missing"
            )
            return svc.deleteSingleWhatsAppMessage(messageQuery, selectLastMessage, scope, confirmed)
        }

        fun deleteWhatsAppConversation(
            contactName: String,
            confirmed: Boolean = false
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "whatsapp_delete_chat",
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings to manage WhatsApp conversations.",
                failureReason = "accessibility_service_disabled",
                target = contactName,
                executionStatus = "permission_missing"
            )
            return svc.deleteWhatsAppConversation(contactName, confirmed)
        }

        fun sendApprovedAppChatMessage(
            appName: String,
            expectedRecipient: String,
            expectedMessage: String,
            pendingActionId: String
        ): AccessibilityActionOutcome {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = "app_chat_send_approved",
                message = "Zoni Accessibility Service is not enabled. Please enable Accessibility Service or send manually in $appName.",
                failureReason = "accessibility_service_disabled"
            )
            return svc.sendApprovedAppChatMessage(
                appName = appName,
                expectedRecipient = expectedRecipient,
                expectedMessage = expectedMessage,
                pendingActionId = pendingActionId
            )
        }

        fun performExplicitActionDetailedJson(command: String): String {
            val svc = instance ?: return AccessibilityActionOutcome(
                success = false,
                verified = false,
                actionType = command,
                message = "Zoni Accessibility Service is not enabled. Enable it in Android Accessibility Settings.",
                failureReason = "accessibility_service_disabled"
            ).toJson()

            val clean = command.trim()
            val lower = clean.lowercase()
            val outcome = when {
                lower == "home" || lower == "go_home" -> svc.performGlobalNavigationDetailed("home")
                lower == "back" || lower == "go_back" -> svc.performGlobalNavigationDetailed("back")
                lower == "recents" -> svc.performGlobalNavigationDetailed("recents")
                lower == "notifications" -> svc.performGlobalNavigationDetailed("notifications")
                lower == "scroll_down" || lower == "scroll down" || lower == "swipe_down" -> svc.scrollScreenDetailed("down")
                lower == "scroll_up" || lower == "scroll up" || lower == "swipe_up" -> svc.scrollScreenDetailed("up")
                lower == "scroll_left" || lower == "scroll left" || lower == "swipe_left" || lower == "swipe left" -> svc.scrollScreenDetailed("left")
                lower == "scroll_right" || lower == "scroll right" || lower == "swipe_right" || lower == "swipe right" -> svc.scrollScreenDetailed("right")
                lower == "read_screen" -> svc.readVisibleScreenDetailed(80)
                lower.startsWith("tap:") -> svc.tapElementByTextDetailed(clean.substringAfter(":").trim())
                lower.startsWith("click:") -> svc.tapElementByTextDetailed(clean.substringAfter(":").trim())
                lower.startsWith("type:") -> {
                    val rest = clean.substringAfter(":")
                    val parts = rest.split("|", limit = 2)
                    if (parts.size == 2) svc.enterTextDetailed(parts[0], parts[1])
                    else svc.enterTextDetailed("", parts[0])
                }
                else -> svc.tapElementByTextDetailed(clean)
            }
            return outcome.toJson()
        }

        fun performExplicitAction(command: String): Boolean {
            val svc = instance ?: return false
            val clean = command.trim()
            val lower = clean.lowercase()
            return when {
                lower == "home" || lower == "go_home" -> svc.performGlobalNavigationDetailed("home").success
                lower == "back" || lower == "go_back" -> svc.performGlobalNavigationDetailed("back").success
                lower == "recents" -> svc.performGlobalNavigationDetailed("recents").success
                lower == "notifications" -> svc.performGlobalNavigationDetailed("notifications").success
                lower == "scroll_down" || lower == "scroll down" || lower == "swipe_down" -> svc.scrollScreenDetailed("down").success
                lower == "scroll_up" || lower == "scroll up" || lower == "swipe_up" -> svc.scrollScreenDetailed("up").success
                lower == "scroll_left" || lower == "scroll left" || lower == "swipe_left" || lower == "swipe left" -> svc.scrollScreenDetailed("left").success
                lower == "scroll_right" || lower == "scroll right" || lower == "swipe_right" || lower == "swipe right" -> svc.scrollScreenDetailed("right").success
                lower.startsWith("tap:") -> svc.tapElementByTextDetailed(clean.substringAfter(":").trim()).success
                lower.startsWith("click:") -> svc.tapElementByTextDetailed(clean.substringAfter(":").trim()).success
                lower.startsWith("type:") -> {
                    val rest = clean.substringAfter(":")
                    val parts = rest.split("|", limit = 2)
                    if (parts.size == 2) svc.enterTextDetailed(parts[0], parts[1]).success
                    else svc.enterTextDetailed("", parts[0]).success
                }
                else -> svc.tapElementByTextDetailed(clean).success
            }
        }
    }
}

/**
 * Pure, JVM-testable validation helpers for Phase 6 verified WhatsApp Send automation.
 */
object WhatsAppAutomationValidator {

    private val WHATSAPP_PACKAGES = setOf("com.whatsapp", "com.whatsapp.w4b")
    private val SEND_LABELS = setOf("send", "পাঠান", "भेजें", "भेजे", "send message")

    fun isWhatsAppPackage(packageName: String?): Boolean {
        val clean = packageName?.trim()?.lowercase().orEmpty()
        return clean in WHATSAPP_PACKAGES
    }

    fun isSendButtonNode(
        viewId: String?,
        contentDescription: String?,
        text: String?,
        isEnabled: Boolean,
        isVisible: Boolean
    ): Boolean {
        if (!isEnabled || !isVisible) return false
        val vid = viewId?.trim()?.lowercase().orEmpty()
        if (vid == "com.whatsapp:id/send" ||
            vid == "com.whatsapp.w4b:id/send" ||
            vid.endsWith(":id/send") ||
            vid.endsWith(":id/send_container")
        ) {
            return true
        }
        val desc = contentDescription?.trim()?.lowercase().orEmpty()
        val txt = text?.trim()?.lowercase().orEmpty()
        return desc in SEND_LABELS || txt in SEND_LABELS
    }

    fun composerMatchesApprovedMessage(composerText: String?, approvedMessage: String): Boolean {
        val actual = composerText?.trim()?.replace(Regex("\\s+"), " ").orEmpty()
        val expected = approvedMessage.trim().replace(Regex("\\s+"), " ")
        if (expected.isEmpty()) return false
        return actual == expected
    }

    fun matchesExpectedRecipient(
        visibleLabels: List<String>,
        expectedRecipient: String,
        expectedPhone: String
    ): Boolean {
        val cleanName = expectedRecipient.trim().lowercase()
        val phoneDigits = expectedPhone.filter { it.isDigit() }
        val tailDigits = if (phoneDigits.length >= 7) phoneDigits.takeLast(7) else phoneDigits

        if (cleanName.isEmpty() && tailDigits.isEmpty()) return false

        val headerSlice = visibleLabels.take(12)
        for (label in headerSlice) {
            val lower = label.trim().lowercase()
            if (cleanName.isNotEmpty() && lower.contains(cleanName)) {
                return true
            }
            if (tailDigits.length >= 7) {
                val labelDigits = label.filter { it.isDigit() }
                if (labelDigits.contains(tailDigits)) {
                    return true
                }
            }
        }
        return false
    }

    fun verifyOutgoingMessageVisible(
        visibleChatLabels: List<String>,
        composerText: String,
        expectedMessage: String
    ): Boolean {
        val cleanExpected = expectedMessage.trim()
        if (cleanExpected.isEmpty()) return false
        val snippet = cleanExpected.take(40).lowercase()
        val foundInChat = visibleChatLabels.any { it.lowercase().contains(snippet) }
        val composerCleared = composerText.trim().isEmpty() || !composerText.trim().equals(cleanExpected, ignoreCase = true)
        return foundInChat && composerCleared
    }
}

/**
 * Controlled App-Specific Adapter Registry for Generic Messaging Apps (Root Cause 7).
 * Never assumes all messaging apps share the same UI — only explicitly tested adapters are allowed.
 */
data class SupportedAppChatAdapter(
    val appName: String,
    val aliases: Set<String>,
    val packageNames: Set<String>,
    val composerIdHints: List<String>,
    val sendIdHints: List<String>,
    val sendDescriptions: Set<String>
) {
    fun matchesPackage(pkg: String?): Boolean {
        val clean = pkg?.trim()?.lowercase().orEmpty()
        return clean in packageNames
    }

    fun matchesSendButton(
        viewId: String?,
        contentDescription: String?,
        text: String?,
        isEnabled: Boolean,
        isVisible: Boolean
    ): Boolean {
        if (!isEnabled || !isVisible) return false
        val vid = viewId?.trim()?.lowercase().orEmpty()
        if (sendIdHints.any { vid.contains(it) }) return true
        val desc = contentDescription?.trim()?.lowercase().orEmpty()
        val txt = text?.trim()?.lowercase().orEmpty()
        return desc in sendDescriptions || txt in sendDescriptions
    }
}

object AppChatAdapterRegistry {
    private val SEND_COMMON = setOf("send", "পাঠান", "भेजें", "भेजे", "send message")

    val SUPPORTED_ADAPTERS: List<SupportedAppChatAdapter> = listOf(
        SupportedAppChatAdapter(
            appName = "Telegram",
            aliases = setOf("telegram", "টেলিগ্রাম", "टेलीग्राम"),
            packageNames = setOf("org.telegram.messenger", "org.telegram.messenger.web"),
            composerIdHints = listOf("message", "chat_edit", "edit"),
            sendIdHints = listOf(":id/send", "send_button"),
            sendDescriptions = SEND_COMMON
        ),
        SupportedAppChatAdapter(
            appName = "Instagram",
            aliases = setOf("instagram", "insta", "ইনস্টাগ্রাম", "ইন্সটাগ্রাম", "इंस्टाग्राम"),
            packageNames = setOf("com.instagram.android"),
            composerIdHints = listOf("row_thread_composer_edittext", "message"),
            sendIdHints = listOf("row_thread_composer_button_send", ":id/send"),
            sendDescriptions = SEND_COMMON
        ),
        SupportedAppChatAdapter(
            appName = "Messenger",
            aliases = setOf("messenger", "মেসেঞ্জার", "मैसेंजर"),
            packageNames = setOf("com.facebook.orca"),
            composerIdHints = listOf("composer", "message", "text_input"),
            sendIdHints = listOf(":id/send", "send_button"),
            sendDescriptions = SEND_COMMON
        )
    )

    fun findAdapter(appQuery: String?): SupportedAppChatAdapter? {
        val clean = appQuery?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return null
        return SUPPORTED_ADAPTERS.firstOrNull { adapter ->
            adapter.appName.equals(clean, ignoreCase = true) ||
                clean in adapter.aliases ||
                clean in adapter.packageNames
        }
    }
}

/**
 * Thread-safe idempotency and duplicate-send guard ensuring the same actionId or the same
 * recipient+message cannot be double-sent by rapid voice/tool triggers.
 */
object WhatsAppSendDeduplicator {
    private val processedIds = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val recentContentSends = java.util.concurrent.ConcurrentHashMap<String, Long>()

    fun tryAcquire(pendingActionId: String): Boolean {
        val key = pendingActionId.trim()
        if (key.isEmpty()) return false
        return processedIds.add(key)
    }

    fun release(pendingActionId: String) {
        processedIds.remove(pendingActionId.trim())
    }

    private fun buildContentKey(channel: String, recipientKey: String, message: String): String {
        val cleanChannel = channel.trim().lowercase()
        val cleanRecipient = recipientKey.trim().lowercase().replace(Regex("\\s+"), "")
        val cleanMessage = message.trim().replace(Regex("\\s+"), " ").lowercase()
        return "$cleanChannel|$cleanRecipient|$cleanMessage"
    }

    /**
     * Prevents duplicate direct sends to the same recipient with the same message within [windowMs].
     */
    @Synchronized
    fun tryAcquireDirectSend(
        channel: String,
        recipientKey: String,
        message: String,
        nowMs: Long = System.currentTimeMillis(),
        windowMs: Long = 8000L
    ): Boolean {
        val key = buildContentKey(channel, recipientKey, message)
        val lastSent = recentContentSends[key]
        if (lastSent != null && (nowMs - lastSent) < windowMs) {
            return false
        }
        recentContentSends[key] = nowMs
        // Prune stale entries older than 60s
        if (recentContentSends.size > 64) {
            val cutoff = nowMs - 60_000L
            recentContentSends.entries.removeIf { it.value < cutoff }
        }
        return true
    }

    @Synchronized
    fun releaseDirectSend(channel: String, recipientKey: String, message: String) {
        recentContentSends.remove(buildContentKey(channel, recipientKey, message))
    }

    fun resetForTests() {
        processedIds.clear()
        recentContentSends.clear()
    }
}
