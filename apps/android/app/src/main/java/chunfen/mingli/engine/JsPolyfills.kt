package chunfen.mingli.engine

/**
 * 纯 JS 垫片：安卓沙箱不提供的 Web API。
 *
 * 工单 02 预言过这个缺口：`@astrologer/ephemera` 的 `ephemeris.mjs` 在
 * `wrapInstance` 里用了 `new TextEncoder()` / `new TextDecoder()`
 * （与 wasm 内存交换字符串），而 AndroidX JavaScriptSandbox 是受限 isolate，
 * **不提供 TextEncoder / TextDecoder**。
 *
 * 工单 02 在 node:vm 沙箱里也复现了同样的报错（`TextEncoder is not defined`），
 * 说明这不是安卓独有 —— 任何精简 JS 运行时都要补。
 *
 * 这里注入一份符合 WHATWG 标准的最小实现：
 * - `TextEncoder.encode(str)` → UTF-8 字节
 * - `TextDecoder.decode(bytes)` → UTF-8 字符串
 *
 * 沙箱里 wasm 内存交换的字符串都是 ASCII 与少量中文（版本号、错误消息），
 * 但实现按完整 UTF-8 写，不做简化。
 */
object JsPolyfills {

    /** 注入到沙箱全局的垫片脚本。 */
    val SCRIPT: String = """
        (function () {
          if (typeof globalThis.TextEncoder !== 'undefined') return;

          function Utf8Encode(input) {
            var str = String(input);
            var bytes = [];
            for (var i = 0; i < str.length; i++) {
              var code = str.charCodeAt(i);
              // 处理代理对
              if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
                var next = str.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                  code = (code - 0xd800) * 0x400 + (next - 0xdc00) + 0x10000;
                  i++;
                }
              }
              if (code < 0x80) {
                bytes.push(code);
              } else if (code < 0x800) {
                bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
              } else if (code < 0x10000) {
                bytes.push(
                  0xe0 | (code >> 12),
                  0x80 | ((code >> 6) & 0x3f),
                  0x80 | (code & 0x3f)
                );
              } else {
                bytes.push(
                  0xf0 | (code >> 18),
                  0x80 | ((code >> 12) & 0x3f),
                  0x80 | ((code >> 6) & 0x3f),
                  0x80 | (code & 0x3f)
                );
              }
            }
            return new Uint8Array(bytes);
          }

          function Utf8Decode(bytes) {
            if (!bytes || bytes.length === 0) return '';
            var view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
            var out = '';
            var i = 0;
            while (i < view.length) {
              var byte = view[i++];
              var code;
              if (byte < 0x80) {
                code = byte;
              } else if (byte >= 0xc0 && byte < 0xe0) {
                code = ((byte & 0x1f) << 6) | (view[i++] & 0x3f);
              } else if (byte >= 0xe0 && byte < 0xf0) {
                code = ((byte & 0x0f) << 12) | ((view[i++] & 0x3f) << 6) | (view[i++] & 0x3f);
              } else {
                code =
                  ((byte & 0x07) << 18) |
                  ((view[i++] & 0x3f) << 12) |
                  ((view[i++] & 0x3f) << 6) |
                  (view[i++] & 0x3f);
              }
              if (code > 0xffff) {
                code -= 0x10000;
                out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
              } else {
                out += String.fromCharCode(code);
              }
            }
            return out;
          }

          globalThis.TextEncoder = function TextEncoder() {};
          globalThis.TextEncoder.prototype.encode = function (input) { return Utf8Encode(input); };
          globalThis.TextEncoder.prototype.encoding = 'utf-8';

          globalThis.TextDecoder = function TextDecoder(encoding) {
            if (encoding && String(encoding).toLowerCase() !== 'utf-8' && String(encoding).toLowerCase() !== 'utf8') {
              throw new RangeError('仅支持 utf-8，实际：' + encoding);
            }
          };
          globalThis.TextDecoder.prototype.decode = function (bytes) { return Utf8Decode(bytes); };
          globalThis.TextDecoder.prototype.encoding = 'utf-8';
        })();
    """.trimIndent()
}
