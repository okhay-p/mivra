package com.okhayp.mivra.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.data.CatalogModel
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ModelPickerSheet(
    picker: ModelPickerState?,
    isLoading: Boolean,
    isUpdating: Boolean,
    onSelectModel: (modelId: String, effort: String?, closeAfter: Boolean) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var searchQuery by remember { mutableStateOf("") }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "Model",
                style = MaterialTheme.typography.titleLarge,
            )

            if (isLoading && picker == null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    LoadingIndicator()
                }
                return@ModalBottomSheet
            }

            if (picker == null) {
                Text(
                    text = "Could not load available models from server.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 24.dp),
                )
                return@ModalBottomSheet
            }

            picker.unavailable?.let { reason ->
                val semantics = LocalMivraSemanticColors.current
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.medium,
                    color = semantics.destructiveContainer,
                    contentColor = semantics.onDestructiveContainer,
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Outlined.WarningAmber, contentDescription = null)
                        Text(text = reason, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            val modelsById = remember(picker.models) { picker.models.associateBy { it.id } }
            val currentModel = modelsById[picker.current.model]

            // Reasoning effort selector for the currently selected model (ADR-012).
            currentModel?.reasoning?.takeIf { it.efforts.isNotEmpty() }?.let { reasoning ->
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = "Reasoning effort",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        FilterChip(
                            selected = picker.current.effort == null,
                            enabled = !isUpdating,
                            onClick = { onSelectModel(picker.current.model, null, false) },
                            label = { Text("Default") },
                        )
                        for (effort in reasoning.efforts) {
                            FilterChip(
                                selected = picker.current.effort == effort,
                                enabled = !isUpdating,
                                onClick = { onSelectModel(picker.current.model, effort, false) },
                                label = { Text(effort.replaceFirstChar { it.uppercase() }) },
                            )
                        }
                    }
                }
            }

            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text("Search models…") },
                leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
                singleLine = true,
            )

            val query = searchQuery.trim().lowercase()
            var showAllModels by remember { mutableStateOf(false) }
            val providersById = remember(picker.providers) {
                picker.providers.associateBy { it.id }
            }
            val sections = remember(picker, query, modelsById, showAllModels) {
                buildModelSections(picker, modelsById, query, showAllModels)
            }

            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false),
                contentPadding = PaddingValues(bottom = 24.dp),
            ) {
                sections.forEachIndexed { sectionIndex, (header, items) ->
                    if (sectionIndex > 0) {
                        item(key = "div-$header") {
                            HorizontalDivider(modifier = Modifier.padding(vertical = 4.dp))
                        }
                    }
                    item(key = "header-$header") {
                        Text(
                            text = header,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 8.dp, bottom = 4.dp),
                        )
                    }
                    items(items = items, key = { "$header:${it.id}" }) { model ->
                        val isSelected = model.id == picker.current.model
                        val supporting = modelSupportingLabel(model, providersById)
                        ListItem(
                            headlineContent = {
                                Text(
                                    text = model.name,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            supportingContent = {
                                Text(
                                    text = supporting,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            trailingContent = if (isSelected) {
                                {
                                    Icon(
                                        imageVector = Icons.Outlined.Check,
                                        contentDescription = "Selected",
                                        tint = MaterialTheme.colorScheme.primary,
                                    )
                                }
                            } else {
                                null
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = !isUpdating) {
                                    val nextEffort = model.reasoning?.let { r ->
                                        if (picker.current.effort in r.efforts) picker.current.effort
                                        else r.defaultEffort
                                    }
                                    onSelectModel(model.id, nextEffort, true)
                                },
                        )
                    }
                }
                if (query.isEmpty() && !showAllModels && picker.models.size > sections.sumOf { it.second.size }) {
                    item(key = "show-all-models") {
                        TextButton(
                            onClick = { showAllModels = true },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Browse all ${picker.models.size} models")
                        }
                    }
                }
            }
            Spacer(modifier = Modifier.height(8.dp))
        }
    }
}

private fun buildModelSections(
    picker: ModelPickerState,
    modelsById: Map<String, CatalogModel>,
    query: String,
    showAllModels: Boolean,
): List<Pair<String, List<CatalogModel>>> {
    if (query.isNotEmpty()) {
        val matches = picker.models.filter {
            it.name.lowercase().contains(query) || it.id.lowercase().contains(query)
        }
        return if (matches.isEmpty()) emptyList() else listOf("Matches" to matches)
    }

    val seen = mutableSetOf<String>()
    val result = mutableListOf<Pair<String, List<CatalogModel>>>()

    fun addSection(title: String, ids: List<String>) {
        val list = ids.mapNotNull { id ->
            if (seen.add(id)) modelsById[id] else null
        }
        if (list.isNotEmpty()) result.add(title to list)
    }

    addSection("Pinned", picker.pinned)
    addSection("Recent", picker.recent)
    addSection("Suggested", picker.suggested)

    // Group custom-provider models separately (ADR-012) when not already in Pinned/Recent.
    val customModels = picker.models.filter { it.id.startsWith("custom:") && seen.add(it.id) }
    if (customModels.isNotEmpty()) result.add("Custom providers" to customModels)

    if (showAllModels || result.isEmpty()) {
        val remaining = picker.models.filter { seen.add(it.id) }
        if (remaining.isNotEmpty()) result.add("All models" to remaining)
    }
    return result
}

private fun modelSupportingLabel(
    model: CatalogModel,
    providersById: Map<String, com.okhayp.mivra.data.CustomProviderName>,
): String {
    if (!model.id.startsWith("custom:")) return model.id
    val rest = model.id.removePrefix("custom:")
    val providerId = rest.substringBefore(':', missingDelimiterValue = "")
    val providerName = providersById[providerId]?.name ?: providerId.ifEmpty { "Custom" }
    val verification = when (model.verification) {
        "verified" -> " · verified"
        "failed" -> " · check failed"
        "unverified" -> " · unverified"
        else -> ""
    }
    return "$providerName$verification · ${model.id}"
}

fun shortModelLabel(picker: ModelPickerState?): String {
    if (picker == null) return "Model"
    val id = picker.current.model
    val catalogName = picker.models.firstOrNull { it.id == id }?.name
    val base = catalogName ?: id.substringAfter(':').substringAfterLast('/')
    val effort = picker.current.effort
    return if (!effort.isNullOrBlank()) "$base · $effort" else base
}
