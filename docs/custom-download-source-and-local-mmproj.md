# 自定义下载源 + 手动配对 mmproj

这个分支给 PocketPal 补了两件事，都是针对「官方站连不上、模型又必须手动导入」的场景：

1. **可配置的模型下载源**：把搜索和下载的域名从写死的 `huggingface.co` 改成可配置项，支持 `hf-mirror.com` 之类的镜像或自建反代。
2. **本地模型手动配对 mmproj**：手动导入的 LLM 现在也能在设置里指定一个本地投影文件，配对后即可看图。

## 一、自定义下载源

入口：**设置 → API 设置 → 模型下载源**。

- 留空 = 官方 `https://huggingface.co`。
- 填 `https://hf-mirror.com`、`hf-mirror.com`、`http://192.168.1.10:8080` 都可以，会自动补协议、去掉结尾斜杠。
- 保存后立即生效，无需重启：模型搜索、文件列表、下载地址、设备规则里派生的下载链接全部走新域名。

实现要点：

- `src/config/hfEndpoint.ts`：无依赖的运行时配置模块（只依赖 AsyncStorage），提供 `getHfDomain()` / `getHfHost()` / `persistHfEndpoint()` 等。
- `src/config/urls.ts`：所有 URL 构造器改为调用时取值，避免模块加载期就把域名固化。
- `src/services/deviceRules/parse.ts`：`deriveUrl` 与主机校验跟随配置。
- `src/services/downloads/DownloadManager.ts`：新增 `isAllowedDownloadUrl`，只接受官方域名或当前配置的镜像；**HF 令牌仍然只发送给 `huggingface.co`**，配置镜像不会泄露 token。
- `src/store/HFStore.ts`：暴露 `hfEndpoint` / `setHfEndpoint()` / `resetHfEndpoint()` 给设置页。

## 二、本地模型手动配对 mmproj

原来只有「从 Hugging Face 添加」的模型才有视觉设置面板：本地导入的模型没有 repo 信息，投影模型靠 `author/repo` 前缀匹配，永远匹配不到，面板直接不显示。

改动：

- **导入即分类**：`addLocalModel` 用文件名正则（`mmproj` / `projector`）判定投影文件，标为 `ModelType.PROJECTION`；读取 GGUF 元数据后，若 `architecture === "clip"` 也会补标，文件名不规范也能识别。
- **兼容列表回退**：`getCompatibleProjectionModels` 对本地 LLM 改为返回「所有已下载的本地投影模型」，因为本地模型没有仓库可匹配。
- **允许配对并开启视觉**：`setDefaultProjectionModel` 对本地模型放行，配对成功后自动置 `supportsMultimodal = true`、`visionEnabled = true`、`modelType = VISION`。
- **设置面板显示条件**：`modelStore.canConfigureMultimodal(model)`，本地 LLM 只要存在可用的本地投影模型就会显示「多模态设置」。
- 新增 `modelStore.hasLocalProjectionModels` 与提示文案 `models.multimodal.localProjectionHint`。

### 使用步骤

1. 模型页 → **+** → 本地导入，先导入主权重（如 `Qwen3VL-4B-Instruct-Q4_K_M.gguf`），再导入投影文件（如 `mmproj-Qwen3VL-4B-Instruct-F16.gguf`）。
2. 主权重卡片 → **设置 → 多模态设置 → 投影模型**，选中刚才那个投影文件。
3. 弹窗提示重新加载时点「重新加载」，聊天输入框旁就会出现附图按钮。

> 文件名里请保留 `mmproj` 字样（如 `mmproj-model-f16.gguf`）；即使改名，只要 GGUF 架构是 `clip` 也能被识别。

## 已知边界

- 一套投影文件只对应一个模型的视觉编码器，跨模型配对会加载失败或输出乱码，界面不做强制校验。
- 镜像只影响搜索与下载；Hugging Face 的网页链接（模型页跳转）仍指向官方域名。
- 设备规则与 Whisper/TTS 等内置资源的下载地址仍是官方域名（它们不参与模型搜索）。

## 构建

```bash
npm install
npx tsc --noEmit          # 类型检查
npm run android           # 或 npm run ios
```

APK 需要在 `android/` 下用 Gradle 打包，签名配置见官方仓库文档。
