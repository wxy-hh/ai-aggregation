package chunfen.mingli.design

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog

/** 需要使用者决定的弹窗：标题、说明、次要与主要两个动作 */
@Composable
fun MingliDialog(
    title: String,
    message: String,
    confirm: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    dismiss: String? = null,
    /** 删除、清除这类动作用风险色 */
    risk: Boolean = false,
) {
    Dialog(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .widthIn(max = 360.dp)
                .clip(RoundedCornerShape(20.dp))
                .background(ShellTokens.sheet)
                .border(1.dp, ShellTokens.line, RoundedCornerShape(20.dp))
                .padding(20.dp),
        ) {
            Text(
                title,
                style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ShellTokens.cream),
                modifier = Modifier.semantics { heading() },
            )
            Text(
                message,
                style = TextStyle(fontSize = 14.sp, lineHeight = 24.sp, color = ShellTokens.sub),
                modifier = Modifier.padding(top = 10.dp, bottom = 18.dp),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (dismiss != null) SecondaryButton(dismiss, onDismiss)
                Box(Modifier.weight(1f)) {
                    if (risk) RiskButton(confirm, onConfirm) else PrimaryButton(confirm, onConfirm, trailingIcon = false)
                }
            }
        }
    }
}

/** 次要动作 */
@Composable
fun RowScope.SecondaryButton(text: String, onClick: () -> Unit) {
    SecondaryButton(text, onClick, Modifier.weight(1f))
}

@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier
            .heightIn(min = 52.dp)
            .clip(shape)
            .background(ShellTokens.lift)
            .border(1.dp, ShellTokens.rim, shape)
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = ShellTokens.gold))
    }
}

/** 删除、清除的确认按钮 */
@Composable
private fun RiskButton(text: String, onClick: () -> Unit) {
    Box(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(ShellTokens.fire)
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Bold, color = ShellPaints.riskInk))
    }
}
