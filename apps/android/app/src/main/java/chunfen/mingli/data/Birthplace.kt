package chunfen.mingli.data

/**
 * 公用出生城市条目（形状与 Web 端 `packages/shared/src/birthplace/index.ts` 一致）。
 *
 * 经纬度决定真太阳时修正，时区决定该时刻是否实行过夏令时。
 */
data class Birthplace(
    val name: String,
    val fullName: String,
    val lat: Double,
    val lon: Double,
    val timezone: String,
    val overseas: Boolean,
    val aliases: List<String>,
)

/**
 * 出生城市搜索：与 Web 端 `searchBirthplaces` 逐条对齐（同一份夹具两边跑）。
 *
 * 四级匹配，顺序固定：
 * 1. 全名包含优先（`浙江杭州` 只命中该城市）；
 * 2. 短名包含，或拼音别名前缀命中；
 * 3. 严格匹配一个都没有时，才走宽松兜底（去掉行政后缀后按顺序出现，且开头两字连续，
 *    免得「京东」误命中「北京东城区」）。
 *
 * scope：`china` 只给中国大陆城市（默认），`all` 含海外（星座用）。
 */
object BirthplaceSearch {

    /** 热门城市（全名，Web 端同一份名单） */
    val POPULAR_NAMES: List<String> = listOf(
        "北京市北京城区东城区",
        "北京市北京城区朝阳区",
        "上海市上海城区黄浦区",
        "上海市上海城区浦东新区",
        "广东省广州市天河区",
        "广东省深圳市南山区",
        "浙江省杭州市西湖区",
        "四川省成都市武侯区",
        "湖北省武汉市江汉区",
        "江苏省南京市玄武区",
    )

    /** 城市选择页的常用地点（定稿名单，按全名包含取第一条）；星座另加三个海外城市 */
    private val COMMON_QUERIES = listOf(
        "北京城区东城", "上海城区黄浦", "广州市天河", "深圳市南山", "成都市锦江", "杭州市西湖",
        "武汉市武昌", "西安市雁塔", "南京市鼓楼", "重庆城区渝中", "台北", "香港", "澳门",
    )
    private val COMMON_OVERSEAS_QUERIES = listOf("纽约", "伦敦", "东京")

    fun common(places: List<Birthplace>, scope: String = SCOPE_CHINA): List<Birthplace> {
        val queries = if (scope == SCOPE_ALL) COMMON_QUERIES + COMMON_OVERSEAS_QUERIES else COMMON_QUERIES
        return queries.mapNotNull { q -> places.firstOrNull { q in it.fullName } }
    }

    private val ADMIN_WORD = Regex("(特别行政区|自治州|自治区|自治县|地区|省|市|区|县)")
    private val WHITESPACE = Regex("\\s+")

    fun search(
        places: List<Birthplace>,
        query: String,
        scope: String = SCOPE_CHINA,
        limit: Int = DEFAULT_LIMIT,
    ): List<Birthplace> {
        val pool = if (scope == SCOPE_ALL) places else places.filter { !it.overseas }
        val raw = query.trim().lowercase()
        if (raw.isEmpty()) return pool.filter { isPopular(it) }.take(limit)

        val stripped = if (raw.endsWith("市")) raw.dropLast(1) else raw
        val matches = mutableListOf<Birthplace>()

        // 1. 全名包含优先
        for (place in pool) {
            val full = place.fullName.lowercase()
            if (full.contains(raw) || (stripped != raw && full.contains(stripped))) {
                matches += place
                if (matches.size >= limit) return matches
            }
        }

        // 2. 短名包含，或拼音别名前缀
        for (place in pool) {
            if (matches.any { it === place }) continue
            val short = place.name.lowercase()
            if (short.contains(raw) || (stripped != raw && short.contains(stripped))) {
                matches += place
            } else if (place.aliases.any { it.startsWith(raw) }) {
                matches += place
            }
            if (matches.size >= limit) break
        }

        // 3. 宽松兜底：严格匹配为空时才启用
        if (matches.isEmpty()) {
            val loose = normalizeLoose(raw)
            for (place in pool) {
                if (isLooseMatch(loose, place.fullName)) {
                    matches += place
                    if (matches.size >= limit) break
                }
            }
        }
        return matches
    }

    /** 星座入口：含海外城市，候选少一些 */
    fun searchForAstrology(places: List<Birthplace>, query: String): List<Birthplace> =
        search(places, query, scope = SCOPE_ALL, limit = ASTROLOGY_LIMIT)

    fun popular(places: List<Birthplace>): List<Birthplace> {
        val named = POPULAR_NAMES.mapNotNull { full -> places.firstOrNull { it.fullName == full } }
        return named.ifEmpty { places.take(8) }
    }

    private fun isPopular(place: Birthplace): Boolean = POPULAR_NAMES.contains(place.fullName)

    /** 去掉行政后缀与空白，供宽松匹配使用 */
    private fun normalizeLoose(text: String): String =
        text.lowercase().replace(ADMIN_WORD, "").replace(WHITESPACE, "")

    /** 宽松匹配：query 的字符按顺序出现在 fullName 中，且开头两字连续 */
    private fun isLooseMatch(query: String, fullName: String): Boolean {
        if (query.length < 2) return false
        val target = normalizeLoose(fullName)
        if (!target.contains(query.substring(0, 2))) return false
        var index = 0
        for (char in target) {
            if (index < query.length && char == query[index]) index += 1
            if (index == query.length) return true
        }
        return false
    }

    const val SCOPE_CHINA = "china"
    const val SCOPE_ALL = "all"
    const val DEFAULT_LIMIT = 20
    const val ASTROLOGY_LIMIT = 8
}
