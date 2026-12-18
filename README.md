# code2video

**用代码逐帧制作影片的 Agent Skill。** 有歌时做 MV，没有歌时做知识解说／信息可视化。画面由 Python、numpy、OpenCV / Cairo 等代码计算，ffmpeg 合成；不依赖视频生成模型或传统剪辑时间线。

这个仓库只包含**方法、模板、通用工具与踩坑记录**，不包含样片视频、有版权歌曲、角色设定原图或私人项目数据。

## 包含什么

| 路径 | 内容 |
|---|---|
| [SKILL.md](SKILL.md) | 总入口：双路线流程、关卡、铁律与文件索引 |
| `01_…` – `09_…` | 开工选风格、节奏网格、叙事分镜、角色主体、信息可视化、渲染引擎、声音、踩坑全集、验收与版本纪律 |
| [10_字幕人工打点.md](10_字幕人工打点.md) | 用真人听感定歌词出场帧：锁定正确区、粗打再精修、最小重渲 |
| [subtitle-tapper/](subtitle-tapper/) | 可直接运行的本地浏览器字幕打点台，以及 `lyric_chunker.py`（整句合并、每段至少 5 秒）；零第三方依赖，附开源调研与接入契约 |
| [templates/](templates/) | 创作简报、分镜表、想法池、修改清单模板 |

## 怎么使用这个 skill

把 `code2video` 目录交给支持 `SKILL.md` 的 Agent，或让 Claude Code / Codex 从本目录的 `SKILL.md` 开始阅读。让它先读 `SKILL.md`，再按项目任务阅读对应章节和模板。

典型请求：

> 先读 code2video 的 SKILL.md，按里面的流程为这首歌做一支逐帧代码生成的 MV。先按整句把歌词合成每段至少 5 秒的分句片段，再完成节奏网格与创作简报，最后出关键帧。

或者：

> 按 code2video 的知识可视化方法，把这个主题做成 90 秒以内的逐帧动画短片，先给叙事结构和信息图解方案。

这不是开箱即用的单一命令行渲染器：它规范 Agent 如何设计节奏、表演、镜头、渲染、续渲和验收；具体影片的 Python 源码属于各项目。方法强调先锁定正确部分、一次只改一张清单、全片可独立取帧、以及不擅自消耗渲染资源。

## 字幕打点台

[subtitle-tapper/](subtitle-tapper/) 是随 skill 提供的通用本地校音工具。正常流程仍先让 Agent 根据 MP3 + LRC 自动生成整首字幕卡点初版；只有用户验收发现具体句子或字对不上时，才用本工具对问题句人工粗打、并词和逐帧微调：

- 浏览器里播放原曲，正文纸式逐字格。
- 校音时先粗后细：**粗打整句·一字一拍**（空格逐拍）→ 长按拖拽并成词组 → 点选字组逐帧提前/推后；逐句/逐格模式用于局部补打。
- 普通点击单选；方向键每次前后一帧微调。
- 无修饰键的**长按拖拽**可把相邻字合为一组；合并组中的单字也可长按拖出，或手动拆开。
- 出场力度（轻／标准／强／重击）、加粗、标红强调色三轴独立设置。
- 每句可设句首准备留白，默认 0 秒；留白期间无歌词且不能打点。
- 编辑期间只留本机防崩溃草稿；手动保存、切换歌词片段时写项目，关闭前有浏览器二次确认。
- 只重渲受影响的缓存块，保留已确认的正确歌词与动作时钟。

启动前需要为歌曲准备 `project.json`（音频、基线字幕、输出路径及允许编辑的字）；校正旧版时，正确的句子默认保持锁定，只开放用户指出对不上的句子。格式、操作、渲染器对接与开源出处见 [subtitle-tapper/README.md](subtitle-tapper/README.md)。

```powershell
python -X utf8 "<工作区>/code2video/subtitle-tapper/server.py" --project "<工作区>/my-song/tools/subtitle-tapper/project.json"
```

服务器只监听 `127.0.0.1`，页面不上传音频；默认端口 `18765` 被占用时会自动尝试后续端口。

## 开源调研与归属

字幕打点台的交互调研了以下公开项目，详见工具 README：

- [xw-meow/lyric-tap](https://github.com/xw-meow/lyric-tap) — MIT；连续打点、微调、延迟补偿、回放。
- [leplik/SubStamper](https://github.com/leplik/SubStamper) — MIT；零依赖静态页面、局部重录。
- [Zydr114/MakoLrcStudio](https://github.com/Zydr114/MakoLrcStudio) — AGPL-3.0；逐字切分与按音节校时思路。仅参考公开设计，未复制其源码。

本仓库内的 `subtitle-tapper` 为独立实现，仅用浏览器标准 API 和 Python 标准库。第三方项目名称与设计思想归原作者；本项目不包含其源代码。

## License — 禁止商用

本仓库采用 [PolyForm Noncommercial License 1.0.0](LICENSE)：允许个人学习、研究、修改和非商业分享，**禁止商业用途**。它不是 OSI 认可的开源许可证，而是源码公开的非商业许可；如需商用，须另行取得版权持有人 4everzz 的书面授权。完整条款以 `LICENSE` 为准。

## 复用必须署名

把本 skill 融入自己的仓库时，必须保留 `LICENSE` 与 [NOTICE.md](NOTICE.md)，并在仓库 README／项目说明的显著位置显示署名；若把工具代码或成段文档整合进代码仓库，相关源码文件头或模块说明也必须注明来源和非商业限制。可直接复制：

```text
本项目使用了 code2video（© 2026 4everzz，https://github.com/4everzz/code2video）。
原项目依据 PolyForm Noncommercial License 1.0.0 授权，仅供非商业用途；商业使用需另行取得授权。
```

不得移除或隐藏来源说明，不得将原项目声称为自己的原创，也不得暗示原作者为商业用途背书。
