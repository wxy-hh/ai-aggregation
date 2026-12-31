package chunfen.mingli

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.lifecycle.viewmodel.compose.viewModel
import chunfen.mingli.design.MingliBottomBar
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.engine.Discipline
import chunfen.mingli.feature.CityPickerScreen
import chunfen.mingli.feature.HistoryScreen
import chunfen.mingli.feature.ModuleScreen
import chunfen.mingli.feature.ModuleViewModel
import chunfen.mingli.feature.SettingsScreen
import chunfen.mingli.feature.WaitingScreen

/**
 * 应用外壳：底部五格导航 + 导航图。
 *
 * 五个模块平级（八字 / 紫微 / 奇门 / 星座 / 合盘），另有两个次级页面：
 * 历史（命理档案列表）与城市选择。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MingliApp(container: AppContainer) {
    val navController = rememberNavController()
    // 模块状态放在 Activity 级：切换底栏、进城市页时草稿和结果都在
    val viewModel: ModuleViewModel = viewModel()
    val backStackEntry by navController.currentBackStackEntryAsState()
    // 底部导航只在五个模块页出现；历史与城市选择是全屏的次级页面
    val currentDiscipline = Discipline.byId(backStackEntry?.destination?.route ?: "")

    val computing = viewModel.computing

    Box {
    Scaffold(
        containerColor = ShellTokens.bg,
        // 题图要铺到状态栏下面，顶部内边距交给各页自己处理
        contentWindowInsets = WindowInsets(0),
        bottomBar = {
            // 键盘弹出时收起底栏
            if (currentDiscipline != null && !WindowInsets.isImeVisible) {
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
                        onReturnToRecord = { navController.navigate(ROUTE_HISTORY) },
                        discipline = discipline,
                        viewModel = viewModel,
                        onOpenCity = { target -> navController.navigate("city/$target/${discipline.id}") },
                        onOpenHistory = { navController.navigate(ROUTE_HISTORY) },
                        onBackToBazi = {
                            navController.navigate(Discipline.BAZI.id) {
                                popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                    )
                }
            }
            composable(ROUTE_HISTORY) {
                Box(Modifier.navigationBarsPadding()) {
                    HistoryScreen(
                        viewModel = viewModel,
                        onBack = { navController.popBackStack() },
                        onRerun = { discipline ->
                            navController.navigate(discipline.id) {
                                popUpTo(navController.graph.findStartDestination().id)
                                launchSingleTop = true
                            }
                        },
                        onOpenSettings = { navController.navigate(ROUTE_SETTINGS) },
                    )
                }
            }
            composable(ROUTE_SETTINGS) {
                Box(Modifier.statusBarsPadding().navigationBarsPadding()) {
                    SettingsScreen(container = container, viewModel = viewModel, onBack = { navController.popBackStack() })
                }
            }
            composable(ROUTE_CITY) { entry ->
                val target = entry.arguments?.getString(ARG_TARGET) ?: TARGET_SELF
                val discipline = Discipline.byId(entry.arguments?.getString(ARG_MODULE) ?: "") ?: Discipline.BAZI
                Box(Modifier.statusBarsPadding().navigationBarsPadding().imePadding()) {
                    CityPickerScreen(
                        container = container,
                        discipline = discipline,
                        onPick = { picked ->
                            viewModel.applyCity(discipline, target, picked)
                            navController.popBackStack()
                        },
                        onBack = { navController.popBackStack() },
                    )
                }
            }
        }
    }

    // 计算中盖住整个应用；返回键取消本次计算
    if (computing != null) {
        BackHandler { viewModel.cancel() }
        WaitingScreen(computing, onSkip = viewModel::skipReveal, onCancel = viewModel::cancel)
    }
    }
}

const val ROUTE_HISTORY = "history"
const val ROUTE_SETTINGS = "settings"
const val ROUTE_CITY = "city/{target}/{module}"
const val ARG_TARGET = "target"
const val ARG_MODULE = "module"
const val TARGET_SELF = "self"
const val TARGET_PARTNER = "partner"
