package family.hardy.home.model

enum class ContextMode(val wire: String, val label: String) {
    Fast("fast", "Fast"), Middle("middle", "Middle"), High("high", "High");
    companion object { fun fromWire(value: String?) = entries.firstOrNull { it.wire == value } ?: Fast }
}
