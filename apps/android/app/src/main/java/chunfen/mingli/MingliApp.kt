package chunfen.mingli

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import chunfen.mingli.design.DiamondMark
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.engine.Discipline
import chunfen.mingli.feature.CityPickerScreen
import chunfen.mingli.feature.HistoryScreen
import chunfen.mingli.feature.ModuleScreen
import chunfen.mingli.feature.ModuleViewModel

/**
 * 应用外壳：底部五格导航 + 导航图。
 *
 * 五个模块平级（八字 / 紫微 / 奇门 / 星座 / 合盘），另有两个次级页面：
 * 历史（命理档案列表）与城市选择。
 */
@Composable
fun MingliApp(container: AppContainer) {
    val navController = rememberNavController()
    var cityResults by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    val backStackEntry by navController.currentBackStackEntryAsState()
    // 底部导航只在五个模块页出现；历史与城市选择是全屏的次级页面
    val currentDiscipline = Discipline.byId(backStackEntry?.destination?.route ?: "")

    Scaffold(
        containerColor = MingliTokens.bg,
        bottomBar = {
            if (currentDiscipline != null) {
                MingliBottomBar(
                    current = currentDiscipline,
                    onSelect = { discipline ->
                        navController.navigate(discipline.id) {
                            // 底栏切换要压平返回栈，否则连点几次会叠出一串页面
                            popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                            launchSingleTop = true
                            restoreState = true
                        }
                    },
                )
            }
        },
    ) { padding ->
        NavHost(
            navController = navController,
            startDestination = Discipline.BAZI.id,
            modifier = Modifier.padding(padding),
        ) {
            Discipline.entries.forEach { discipline ->
                composable(discipline.id) {
                    ModuleScreen(
                        discipline = discipline,
                        cityResults = cityResults,
                        onCityPicked = { target, cityKey ->
                            cityResults = cityResults + (target to cityKey)
                        },
                        onCityResultConsumed = { target ->
                            cityResults = cityResults - target
                        },
                        onOpenCity = { target ->
                            val scope = if (discipline == Discipline.ASTROLOGY) "all" else "china"
                            navController.navigate("city/$target/$scope")
                        },
                        onOpenHistory = { navController.navigate(ROUTE_HISTORY) },
                    )
                }
            }
            composable(ROUTE_HISTORY) {
                HistoryScreen(container = container, onBack = { navController.popBackStack() })
            }
            composable(ROUTE_CITY) { entry ->
                val target = entry.arguments?.getString(ARG_TARGET) ?: TARGET_SELF
                val scope = entry.arguments?.getString(ARG_SCOPE) ?: "china"
                CityPickerScreen(
                    container = container,
                    scope = scope,
                    onPick = { picked ->
                        // 城市库里有同名不同经纬的条目，回填要带上经纬
                        cityResults = cityResults + (target to ModuleViewModel.cityKeyOf(picked))
                        navController.popBackStack()
                    },
                    onBack = { navController.popBackStack() },
                )
            }
        }
    }
}

/**
 * 底部五格导航：宋体两字 + 菱形选中记号（样稿没有图标体系，不画图标）。
 *
 * 每格热区远大于 44dp。
 */
@Composable
fun MingliBottomBar(
    current: Discipline,
    onSelect: (Discipline) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(MingliTokens.bg2)
            .navigationBarsPadding()
            .padding(vertical = 6.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
    ) {
        Discipline.entries.forEach { discipline ->
            val selected = discipline == current
            val label = discipline.shortLabel
            Column(
                modifier = Modifier
                    .weight(1f)
                    .height(56.dp)
                    .clickable { onSelect(discipline) }
                    .testTag("tab-$label")
                    .semantics { contentDescription = label },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                DiamondMark(if (selected) MingliTokens.gold else MingliTokens.surface2)
                Spacer(Modifier.height(4.dp))
                Text(
                    text = label,
                    style = TextStyle(
                        fontSize = 12.sp,
                        fontFamily = SerifFamily,
                        color = if (selected) MingliTokens.gold else MingliTokens.t3,
                    ),
                )
            }
        }
    }
}

const val ROUTE_HISTORY = "history"
const val ROUTE_CITY = "city/{target}/{scope}"
const val ARG_TARGET = "target"
const val ARG_SCOPE = "scope"
const val TARGET_SELF = "self"
const val TARGET_PARTNER = "partner"
