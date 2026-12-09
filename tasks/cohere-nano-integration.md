# Cohere Transcribe 2 Nano 整合計畫

日期：2026-12-09。這是規劃文件，尚未實作或驗收。

> **2026-12-09 狀態：N0 不通過，整合暫停。** 真實會議錄音上 Nano 速度約為 turbo 的 5.4 倍，但人工校對片段的 CER 為 41%，產品設定（turbo 加術語）為 29%；Nano 也不支援術語提示。詳見第 4 節「N0 結果」。第 2、3 節與 N1 之後的設計保留，供日後模型改版或有新證據時重新評估。本機離線原則不變：模型與執行檔只在明確執行準備指令時下載，辨識過程不連網。

基準版本為 v0.12.0。比較腳本與實驗紀錄在 `bench/cohere-nano` 分支：

- 05a479f：新增比較腳本
- 9f8b04c：比較腳本加上 `--turbo-language`
- 之後：比較腳本加上 `--nano-mode`、`--terms`，記錄 N0 結果

## 1. 背景與目標

[Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) 是 2026-12 發布的開放權重 ASR 模型，授權 Apache 2.0，有兩種大小：

- 2B 版
- Nano 版：450M 參數

支援 14 種語言，包括中文（zh）。架構是 Conformer 編碼器加 Transformer 解碼器，不是 Whisper，所以 faster-whisper／CTranslate2 不能直接載入。

官方推論方式：

- `transformers`：需 GitHub main 版、Python 3.11 以上與 PyTorch。專案鎖定 Python 3.10，兩者衝突。
- vLLM 與 `fast-gpu-asr`：只支援 NVIDIA GPU。

模型卡列出的社群方案：

- [CrispASR](https://github.com/CrispStrobe/CrispASR)：ggml 的 C++ 實作，有 Windows CPU 預編譯執行檔。
- GGUF 權重：[cstr/cohere-transcribe-2.0-nano-GGUF](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF)。

### 1.1 實測結果（2026-12-09，本機 CPU，8 執行緒）

| 項目 | 設定 |
|---|---|
| 素材 | `temp/mixed_zh_en_5min.wav`，300 秒 Windows TTS 中英混合合成音檔 |
| 參考稿 | 由 `temp/mixed_zh_en_5min.json` 的 16 段原文組成 |
| turbo | faster-whisper int8，產品預設參數（beam 5、VAD、中文引導句） |
| Nano | CrispASR v0.8.57 加 `cohere-transcribe-2-nano-q8_0.gguf`，`-l zh` |

| 模型 | 總耗時（含載入） | RTFx | 整體 CER | 中文字 CER | 英文詞轉出 |
|---|---|---|---|---|---|
| turbo（`zh`，2 次中位數） | 296.3 s | 1.01 | 47.84% | 20.03% | 116 / 332 |
| turbo（`mixed`，1 次） | 344.4 s | 0.87 | 48.70% | 23.30% | 112 / 332 |
| Nano q8_0（2 次中位數） | 37.1 s | 8.09 | 7.60% | 7.20% | 318 / 332 |

CER 計算時，兩邊都先完整轉簡體（OpenCC t2s），並去掉標點與空白。

觀察：

- turbo 不論用 `zh` 或 `mixed`，都漏掉約三分之二的英文段落，也有整句重複。
- Nano 的錯誤主要是同音字，例如介面→界面、本機→本基、抽液→抽翼。
- Nano 輸出簡體，還會出現「爲」這類異體字。
- 這份素材語速平穩、無雜音、單人發話，結論不能直接推到真實會議。

### 目標

1. 提供 Nano 作為新的 CPU 辨識選項：真實會議的速度至少為 turbo 的 4 倍，準確度不低於 turbo。
2. 沿用既有任務流程：
   - 逐段保存
   - 暫停／繼續
   - 取消
   - 續跑（H50a）
   - 人工修訂
   - 匯出
3. 模型與執行檔的準備方式比照現有模型：固定版本、驗證雜湊、離線載入。

### 非目標

- 2B 版：CPU 速度未知，GPU 部署另需 CUDA 版 CrispASR 或 vLLM。等 N4 之後再評估。
- GPU 上的 Nano。
- 取代 turbo 或改變預設模型。預設是否切換由 N4 決定。
- 使用 `transformers` 或 PyTorch 推論。
- 說話者分離、即時串流。

## 2. 現況與差異

### 2.1 辨識流程綁定 faster-whisper

`app/transcriber.py` 直接使用以下 faster-whisper 功能：

| 功能 | 位置 | Nano／CrispASR 對應 |
|---|---|---|
| `WhisperModel` 載入與 `compute_type` 回報 | `_transcribe` | 改成外部執行檔，沒有 compute_type |
| `initial_prompt`（中文引導句、術語、前文） | `transcription_options`、`context_prompt` | **不支援**，Nano 沒有提示或自訂詞彙 |
| `hf_tokenizer` 計算提示 token 上限 | `_transcribe`、`token_encoder` | 不需要 |
| `vad_filter=True` | `transcription_options` | 不需要。CrispASR 會在靜音處自動切 35 秒片段 |
| `word_timestamps`，配合 `trim_at_cut` 截斷切點 | `_transcribe_rolling` | 由 `-ojf` 輸出逐字時間，格式需實測 |
| 切點獨立重辨識比對 | `check_cut` | 可沿用，改呼叫 Nano |
| 語言鎖定 `LanguageLock` | `app/rolling.py` | 可沿用，見 2.3 |
| `run_info` 記錄套件版本與 revision | `run_info` | 改記 CrispASR 版本與 GGUF 雜湊 |

rolling 模式（預設）會先用 silero VAD 把音檔切成約 600 秒的區塊，每塊各自推論。Nano 可以每塊呼叫一次 CrispASR，所以以下機制都可以沿用：

- 暫停點、取消、續跑
- 區塊時間平移
- 記憶體上界

whole 模式要一次讀入整段音檔，Nano 第一階段不支援。

### 2.2 語言

`TranscriptionLanguage` 目前有 12 個選項：zh、en、ja、ko、yue、fr、de、es、vi、th、auto、mixed。

Nano 支援：ar、de、el、en、es、fr、it、ja、ko、nl、pl、pt、vi、zh，以及自動偵測。

- **不支援 yue、th**，比照 `YUE_MODELS` 的作法，在前後端擋下。
- `mixed` 對應 Nano 的 `zh`：實測中文模式可正確轉出英文段落。
- `auto` 對應 CrispASR 的 `-l auto`。

### 2.3 繁體轉換

`app/formatter.py` 的 `convert_text` 刻意只轉換 `_simplified_only` 集合中的字，避免把正確的繁體字轉錯。Whisper 本來就多半輸出繁體，所以這個設計夠用。

Nano 輸出整段簡體，實測時「确」沒有被轉換。可選的作法：

- 對 Nano 改用 OpenCC s2tw（或 s2twp），再處理異體字（爲→為）。N0 發現 Nano 會輸出「着」，s2t 不會轉成台灣用字「著」，所以不能只用 s2t。
- 或擴充 `_simplified_only`。

N1 要用真實逐字稿驗證，確認不會把正確的字轉錯（例如「後／后」「乾／干」）。

### 2.4 子程序與取消

辨識跑在工作子程序中，由 `app/process_control.py` 的 Job Object 管理。CrispASR 是工作子程序再啟動的孫程序。N1 要確認：

- 取消或關閉時，Job Object 會一併結束 CrispASR。
- 取消的反應時間：目前在區塊之間檢查取消。一個 600 秒區塊在 Nano 上約 75 秒，可接受。若不夠快，就在 CrispASR 執行時輪詢 `cancelled()` 並終止它。

### 2.5 外部依賴風險

- CrispASR 是個人維護的社群專案，版本 0.8.x，約每週發版。**授權尚未確認**，N0 必須先確認可以隨工具散布或要求使用者自行下載。
- GGUF 是第三方轉檔，不是 Cohere 官方發布。用 SHA-256 鎖定，並在 N0 以官方 `transformers` 輸出抽樣比對。
- 預編譯執行檔需要 AVX2（2013 年後的 Intel、2015 年後的 AMD）。舊 CPU 要用 `-legacy` 版，或不提供 Nano。

## 3. 設計

### 3.1 辨識引擎介面

在 `app/transcriber.py` 抽出最小介面，turbo 等 Whisper 模型走原路徑，Nano 走新路徑：

```python
class Engine(Protocol):
    def transcribe_block(self, audio: np.ndarray, language: str | None, *, words: bool) -> list[Segment]: ...
    def run_info(self) -> dict: ...
    supports_prompt: bool
```

- `WhisperEngine`：包裝現有 `WhisperModel.transcribe`，行為不變。
- `NanoEngine`：每塊寫出暫存 16 kHz WAV，呼叫 CrispASR，解析 `-ojf` JSON 轉成片段，最後刪除暫存檔。
- `_transcribe_rolling` 改成呼叫 `Engine`。當 `supports_prompt=False` 時，跳過 `context_prompt` 與 token 上限檢查。

N1 開始前先讀 CrispASR 的 JSON 輸出格式，確認片段與逐字時間的欄位。若逐字時間不可靠，第一階段就讓 Nano 關閉 lookahead 與切點比對（`lookahead_sec=0`、`cut_check_sec=0`），只在 VAD 找到的靜音處切塊。

### 3.2 設定與模型清單

`app/config.py`：

- `ModelName` 加入 `"cohere-nano"`。
- 新增 `NANO_ASSETS`：鎖定 CrispASR 版本、zip 的 SHA-256、GGUF 檔名與 SHA-256。
- 新增 `PROMPTLESS_MODELS = ("cohere-nano",)`。
- 新增 `NANO_LANGUAGES`。

模型目錄 `models/cohere-nano/` 存放：

- `crispasr/`：解壓後的執行檔與 DLL
- `cohere-transcribe-2-nano-q8_0.gguf`
- `ready.json`：記錄來源、版本與雜湊

`app/models.py` 的 `validate_assets` 需依模型種類分開檢查。目前它固定檢查 `model.bin`、`tokenizer.json` 等 CTranslate2 檔案。

### 3.3 模型準備

`scripts/prepare_models.py --model cohere-nano`：

1. 下載固定版本的 CrispASR zip 與 GGUF，驗證 SHA-256。
2. 檢查 CPU 是否支援 AVX2，不支援時明確報錯。
3. 解壓到 `models/cohere-nano/crispasr/`，只接受預期的檔名清單：`crispasr.exe`、`openblas.dll`、`LICENSE`、`THIRD_PARTY_NOTICES.txt`。
4. 在離線狀態下辨識一段內建短音檔，確認執行檔與模型可用。
5. 寫入 `ready.json`。

### 3.4 前端

- 模型選單加入「Cohere Nano（實驗性）」，說明「CPU 快速、不支援專有名詞提示」。
- 選 Nano 時：
  - 停用術語欄位並顯示原因。
  - 停用 yue、th。
  - 已選 whole 模式時提示改用 rolling。
- 中英雙語文字加入 `app/static/i18n.js`。

### 3.5 錯誤碼

新增以下錯誤碼，並加上中英訊息：

- `engine_missing`：執行檔或模型缺少。
- `engine_failed`：CrispASR 非零結束，訊息附上 stderr 的最後幾行。
- `language_unsupported`：沿用既有錯誤碼。

## 4. 階段與閘門

### N0：真實錄音驗證與依賴確認（實作前的閘門）

1. 確認 CrispASR 授權，以及 Windows 執行檔可否隨工具下載使用。
2. 準備 2～3 段真實會議錄音與人工校對稿：
   - 一段多人中文會議
   - 一段中英夾雜、含專有名詞的會議
   - 一段收音較差的錄音
3. 每段用 `scripts/benchmark_cohere_nano.py` 比較以下三組：
   - turbo（`zh`）
   - turbo（`mixed`）
   - Nano q8_0
4. 抽一段用官方 `transformers` 版 Nano 轉錄，確認 GGUF 的輸出與官方一致。可在另一個 Python 3.11 環境進行，不放進專案。
5. 加測 q4_k，評估速度與準確度的取捨。

**通過條件**：

- 真實錄音上，Nano 的中文字 CER 不高於 turbo。
- Nano 的 RTFx 至少為 turbo 的 4 倍。
- 沒有出現大段漏句或重複。

不通過就停在這裡，只保留比較腳本。

### N0 結果（2026-12-09）：不通過

素材：20261201_PM 會議的 9 段 200 秒片段（`temp/cuts-20261201/clip_01～09.wav`，共 30 分鐘），不提交。turbo 為 faster-whisper CPU int8、語言 zh；Nano 為 q8_0、`-l zh`；8 執行緒，各跑一次。

速度（9 段合計）：

| 模型 | 總耗時 | RTFx |
|---|---|---|
| turbo | 1,428 s | 1.26 |
| Nano | 263 s | 6.84 |

Nano 約快 5.4 倍，各段 RTFx 5.1～7.6；turbo 0.80～1.70。

準確度：clip_01 的 0:00～2:10 由使用者手打聽寫，作為參考稿（約 505 字，未含口吃與語助詞，無時間戳）。

| 設定 | CER | 14 個術語命中 |
|---|---|---|
| turbo 加術語 | **29.11%** | 7 |
| turbo，去掉結尾 14 行「謝謝」幻覺 | 33.66% | 3 |
| turbo 原始輸出 | 45.74% | 3 |
| Nano 逐字 | 40.99% | 2 |
| Nano `--transcript-mode clean` | 40.40% | — |

- 術語為「VHB膠、DMSO、Joyce、相容性、卡匣、漏液、90445、氣密測試、軟硬度、茂林、側邊保溫模組、射出」，取自參考稿，屬於最理想情況。
- turbo 結尾的「謝謝」是片段截斷處的幻覺；產品 rolling 模式有切點後文參考（B）處理，所以比較時以去掉幻覺後的數字為準。
- Nano 開頭一整段聽錯（「VHB膠」→「角色比較全一角」、「DMSO會過」→「訂閱的時候」），數字讀成中文（90445→「零四四五」），並保留口吃與語助詞；`clean` 模式幾乎沒有去除中文口吃。
- 其他 8 段沒有人工參考稿，只做兩模型對照：差異率 23%～58%，雙方錯在不同地方，未回聽判斷。
- 合成音檔（第 1.1 節）上 Nano 大勝，是因為 turbo 漏掉英文段落；中文為主的真實會議沒有這個現象。

判定：速度條件通過，準確度條件不通過；Nano 不支援術語提示是結構性缺口。只有一段 130 秒人工參考稿，但差距達 12 個百分點，暫停整合。CrispASR 授權、官方 `transformers` 比對與 q4_k 未進行。

重新評估的時機：Cohere 推出支援提示或自訂詞彙的版本，或 2B 版在 CPU 上有可接受的速度。屆時用同一份參考稿（`temp/n0-pm-20261201/clip_01-ref-0-130.txt`，不提交）與 `--terms` 重跑。

### N1：引擎介面與 Nano 後端（rolling 模式、CPU）

1. 抽出 `Engine` 介面，`WhisperEngine` 行為不變。既有測試必須全部通過，不改任何測試的預期值。
2. 實作 `NanoEngine`，並解析 CrispASR JSON。
3. 完成繁體轉換（2.3），測試用 Nano 的實際輸出做樣本。
4. 驗證子程序與取消行為（2.4）。

測試：

- `NanoEngine` 用假的 CrispASR 執行檔做單元測試，比照比較腳本的作法。
- 加一個標記 `real_model` 的實機測試。

### N2：準備流程與 UI

1. 完成 `prepare_models.py --model cohere-nano`（3.3）。
2. 完成前端選項、語言與術語限制、i18n（3.4）。
3. 完成錯誤碼（3.5）。
4. 更新 README（模型比較表、準備指令）、SPEC.md 與 CHANGELOG。

### N3：完整流程驗收

照 `tasks/validation.md` 的方式逐項確認以下流程：

- 上傳
- 逐段顯示
- 暫停／繼續
- 取消
- 續跑
- 人工修訂
- TXT／MD／SRT 匯出
- 區網模式

另外：

- 用一段 1 小時以上的真實錄音，確認峰值記憶體與總耗時。
- 用比較腳本重跑 N0 的素材，確認整合後的結果與腳本一致。

### N4：預設模型評估（另行決定）

累積一段時間的實際使用後，再決定以下事項：

- CPU 預設是否改為 Nano。
- 是否評估 2B 版與 GPU 版。

## 5. 待確認

- CrispASR 的授權與散布條件。
- CrispASR `-ojf` 輸出格式與逐字時間精度，特別是中文逐字時間。
- `-l auto` 在中英混合會議中的語言判斷是否穩定，還是固定用 `zh` 比較好。
- CrispASR 每次啟動的載入時間（實測約 1 秒）。600 秒區塊可忽略，切點比對的短片段是否需要常駐程序？CrispASR 有 server 模式，需查證。
- 舊 CPU（無 AVX2）使用者是否需要 legacy 版。
