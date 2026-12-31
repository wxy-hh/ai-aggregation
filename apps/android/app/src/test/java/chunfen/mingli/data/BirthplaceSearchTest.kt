package chunfen.mingli.data

import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 城市搜索：与 Web 端逐条一致（同一份夹具两边跑）。
 *
 * 夹具由 `node tooling/scripts/android-engine/export-fixtures.mjs` 从 Web 实现导出。
 */
class BirthplaceSearchTest {

    private val places: List<Birthplace> by lazy {
        BirthplaceLibrary.parse(File("src/main/assets/birthplaces.json").readText())
    }

    @Serializable
    private data class SearchFixture(
        val query: String,
        val scope: String,
        val limit: Int,
        val expected: List<String>,
    )

    private fun fixtures(): List<SearchFixture> {
        val text = checkNotNull(javaClass.classLoader?.getResourceAsStream("birthplace-search-fixtures.json")) {
            "找不到夹具 birthplace-search-fixtures.json"
        }.use { it.readBytes().decodeToString() }
        return Json.decodeFromString<List<SearchFixture>>(text)
    }

    @Test
    fun 与Web夹具逐条一致() {
        val cases = fixtures()
        assertTrue("夹具不该是空的", cases.isNotEmpty())
        for (case in cases) {
            val actual = BirthplaceSearch.search(places, case.query, case.scope, case.limit).map { it.fullName }
            assertEquals("查询「${case.query}」的结果不一致", case.expected, actual)
        }
    }

    @Test
    fun 宽松兜底不会把乱序词命中北京东城区() {
        val hits = BirthplaceSearch.search(places, "京东").map { it.fullName }
        assertTrue("「京东」不该命中北京东城区", "北京市北京城区东城区" !in hits)
    }

    @Test
    fun 不存在的地方返回空() {
        assertTrue(BirthplaceSearch.search(places, "不存在的地方xyz").isEmpty())
    }

    @Test
    fun 默认不含海外但显式要时有() {
        assertTrue(BirthplaceSearch.search(places, "纽约").isEmpty())
        assertTrue(BirthplaceSearch.search(places, "纽约", BirthplaceSearch.SCOPE_ALL).isNotEmpty())
    }

    @Test
    fun 空查询给热门城市() {
        val popular = BirthplaceSearch.search(places, "").map { it.fullName }
        assertTrue("热门城市不该是空的", popular.isNotEmpty())
        assertTrue("热门城市应在名单里", popular.all { it in BirthplaceSearch.POPULAR_NAMES })
    }
}
