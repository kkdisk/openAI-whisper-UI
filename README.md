# 本機離線會議逐字稿

Windows 本機 Web UI，使用 faster-whisper CPU INT8 或 NVIDIA GPU 辨識中文及英文專有名詞。主要輸出帶時間戳 TXT 與附 AI 整理指示的 Markdown，另可下載 SRT。音檔及文字不會由本工具上傳外部服務。

目前版本：**v0.10.0**。v0.10.0 新增家用區網存取：

- 預設仍只限本機，與先前相同。執行 `scripts\setup_lan.py` 設定家用密碼後，同一網路的其他裝置可用電腦名稱或 IP 連線，詳見「家人或其他裝置連線」。
- 其他裝置需輸入家用密碼（30 天內免再輸入，連續輸錯 5 次暫停 60 秒）；這台電腦本身仍不需密碼。設定只保存密碼雜湊。
- `Referrer-Policy` 由 `no-referrer` 改為 `same-origin`，避免瀏覽器把同站表單的來源送成 `null`。

v0.9.1 調整如下：

- 待確認時間中，同一時間點的多段合併為一個「時間 ×n」按鈕，重複點選依序跳到該時間的下一段；「另 N 處」計算其餘段數。
- 載入模型、解碼音軌等無法估算百分比的階段，進度條改為移動的光條；系統設定減少動態效果時改為靜態顯示。

v0.9.0 介面改版如下：

- **逐字稿更緊湊**：語句平常以一般文字顯示，滑過時才顯示框線與浮動操作列，編輯該句時操作列移到下方；「還原原文」只在改過的句子出現，已修訂句的時間旁加上標記。
- **待確認位置可跳轉**：警告改為一行摘要，列出可點選的時間；點選或按「下一個待確認」會捲到該句並高亮，逐字稿中需回聽的句子加上橘色邊線。完整說明收在「查看細節」。
- **狀態區精簡**：主行顯示狀態與百分比，裝置與精度改為標籤，回退 CPU 另有提示；選擇／實際裝置、耗時、活動與暫停時間收在「詳細資訊」。完成時分頁標題加上 ✓。
- **匯出與操作**：轉錄中的 MD 下載改為次要按鈕，並註明只含到哪個時間；TXT／原始 TXT／SRT 收進「其他格式」選單。「取消轉錄」需確認。
- **左側面板**：轉錄中鎖定並收合設定；檔案選擇只保留一個狀態文字。
- **逐字稿搜尋與跟隨**：可搜尋逐字稿（Enter 下一筆、Shift+Enter 上一筆）；新句子出現時自動捲到底，往上捲時顯示「↓ 跳到最新」。編輯時 Alt+↑／↓ 換句、Ctrl+Enter 在後方新增、Esc 離開編輯。

v0.8.1 修正如下：

- 比較工具 `benchmark_cuts.py run` 新增 `--device cuda`、`--compute-type` 與 `--device-index`，可在 GPU 上跑 Breeze 等模型；GPU 結果另存，不覆蓋 CPU 結果，報告標示每組實際的裝置與精度。
- 修正 v0.8.0 README 中 `benchmark_cuts.py` 範例指令的路徑（`scripts\` 後的字元被誤存為控制字元，照抄無法執行）。

v0.8.0 新增如下：

- **切點後文參考**：分段辨識時每塊多送切點後 5 秒音訊給模型參考，並按逐字時間戳只保留切點前的字。實錄 9 個切點中，塊尾自行生成的文字（「謝謝大家」「中文字幕」、連續重複的「好」等）從 6 處降為 0 處；辨識時間約增加兩成。
- **切點自動核對**：每個切點前後的完整片段單獨重新辨識一次並比對，依「生成或錯置／漏句／重複」列出需回聽的切點，其餘標為已自動核對一致。不一致時逐字稿附上核對版本，可一鍵採用。核對版本本身也可能出錯，會有誤報。
- 比較工具 `benchmark_cuts.py`：依既有分段任務的切點，從實際錄音裁出片段比較上述兩項。
- 尚未在 Breeze／GPU 與其他會議錄音上驗證；詳見[驗證紀錄](tasks/validation.md)。

v0.7.2 調整如下：

- 分段辨識時，區塊最後一段結尾超出切點 1 秒內屬正常時間戳誤差，改為自動截齊並計數，不再列為需確認的警告。
- 其他時間調整的警告改記原檔絕對時間（`t=` 格式）；舊任務的紀錄維持塊內相對秒數。
- TXT／MD 標頭改為列出需優先回聽的切點位置，以及未偵測到時間異常的切點數，取代原本一律「切點附近請回聽確認」。

v0.7.1 修正如下：

- 啟動時若任務的 `metadata.json` 無法讀取（寫到一半，或含新版程式才認得的欄位值），原檔改名保留為 `metadata.corrupt-<時間>.json`，不再被「壞損任務」佔位資料覆蓋。
- `segments.jsonl` 的修復改為原子替換，寫入失敗時原檔不變。中段損毀或片段序號跳號時，改寫前先將原檔備份為 `segments.corrupt-<時間>.jsonl`；一般的尾端殘行仍直接截掉，不產生備份。
- metadata、片段檔與修訂檔共用同一套原子寫入；修訂檔也會在 Windows 暫時鎖檔時重試。

v0.7.0 新增如下：

- **Breeze-ASR-25 模型**：MediaTek 針對台灣華語與中英夾雜微調的模型，以 `prepare_models.py --model breeze-asr-25` 準備。五分鐘合成中英測試的錯誤率遠低於 turbo，但在 CPU 上約需錄音長度的 4.7 倍時間，建議搭配 NVIDIA GPU。選用時若裝置為 CPU 或自動，UI 會顯示速度警告。尚未用真實會議錄音驗收。
- 比較工具 `benchmark_transcription.py` 新增 `--language`。

v0.6.1 修正如下：

- 分段辨識時，起點超出區塊音訊的片段（多為模型在塊尾自行生成）會在修訂稿 TXT／MD／SRT 與複製逐字稿中預設排除。原稿與原始 TXT 仍保留這些片段，使用者可在逐字稿中復原。
- 這類片段不再帶入下一塊的前文提示。
- 中途取消時，已完成區塊的切點不再漏記。
- 時間調整的 warning 改以白話摘要顯示。

v0.6.0 重點如下：

- **分段辨識（rolling）改為預設**：逐塊約 600 秒，切在停頓處，時長上限 12 小時。記憶體不隨總長成長；2:24 實錄用 turbo 時，峰值工作集約 1.9 GB，整段模式約 8.9 GB。設 `WHISPER_SEGMENTATION=whole` 可退回整段辨識（上限 180 分鐘）。
- **H50a「從已保存位置續跑」**：重新選擇同一原始檔後接續，可改用其他模型；以 SHA-256 或大小加時長核對來源。
- **關閉服務時不再印出錯誤**：修正 Ctrl+C 關閉服務時的串流與工作程序 traceback。

rolling 尚未完成 R3 長檔驗收與 R1 參數比較；接縫與切點附近請回聽。v0.5.x 的 GPU 自動／手動選擇、首段前回退、文字修訂與 H10 暫停／繼續沿用。逐塊 checkpoint 的完整斷點續跑與說話者分離尚未實作。

## 日常使用

GPU 工作區進度、環境與驗收邊界見 [GPU 開發交接](tasks/gpu-development-handoff.md) 及 [驗證紀錄](tasks/validation.md)。

### GPU 環境及裝置選擇

先停止服務，再為 Windows NVIDIA 電腦安裝鎖定的可選執行庫；CPU 電腦仍可只執行一般 `uv sync --locked --group dev`。

```powershell
uv sync --locked --group dev --extra gpu
.\.venv\Scripts\python.exe scripts\diagnose_gpu.py
# 使用 30 秒內、包含實際語音的本機檔案，完整消費辨識結果：
.\.venv\Scripts\python.exe scripts\diagnose_gpu.py --audio path\to\speech.wav
```

GPU extra 固定 NVIDIA cuBLAS 12.6.4.1／cuDNN 9.5.1.17 的 Windows wheels；既有引擎與 Python 版本不變。程式只在 GPU 路徑註冊目前虛擬環境的 DLL，不修改系統 PATH 或驅動；日常啟動不安裝／下載。之後同步或重裝環境時仍須帶 `--extra gpu`，否則 uv 會移除可選執行庫。安裝依據為 [NVIDIA Windows cuDNN 文件](https://docs.nvidia.com/cudnn/installation/backend/windows/)，本機相容性以實際推論驗證。

UI 預設「自動（優先 GPU）」；可指定 CPU 或 NVIDIA GPU，並選 GPU INT8／FP16 或 FP16。進階設定可指定 GPU 編號，預設 0，不自動挑選空閒卡。API 缺少新欄位時仍按舊 CPU 行為讀取。裝置、實際精度與回退原因保存在任務及 TXT／MD 中；CTranslate2 在此 CPU 實測會把 INT8 以 `int8_float32` 執行。

auto 對首段保存前可分類的 CUDA 裝置／精度／DLL／顯存故障，最多換一個乾淨 CPU 工作程序；缺模型、提示超限、壞檔及未分類崩潰不回退。指定 cuda 時失敗即回報；已有片段後的 CUDA 故障保留原稿及人工修訂，不自動重跑或降模型。暫停仍占用 RAM／VRAM。

診斷預設以 60 秒逾時隔離子程序；無 `--audio` 時只證明模型載入，不能當作推論成功。可用 `--model`、`--compute-type`、`--device-index` 選擇；輸出含程序 RAM 峰值及整張卡的 VRAM 取樣峰值，後者含其他程序且可能漏掉尖峰。

比較工具亦支援 `--device cpu` 或 `--device cuda --compute-type int8_float16`（或 `float16`）及 `--device-index`，沿用相同裝置政策，保存來源 SHA-256、revision、實際精度、載入／解碼／推論時間。比較工具刻意不自動回退，失敗的 GPU 組不會冒充 CPU 組。

完成下方「首次安裝／重建環境」、備妥 `.venv` 與 `small` 模型後，可雙擊 `start.bat`，或在 PowerShell 執行（模型與虛擬環境不包含在 Git 倉庫內）：

```powershell
.\start.bat
```

服務就緒後會開啟 `http://127.0.0.1:8000`。如果瀏覽器未自動開啟，手動輸入此網址即可。

1. 選擇 MP4、MP3、WAV 或 M4A，一次一個檔案。
2. 選填會議名稱、日期、已知與會者與專有名詞；語言預設中文、模型 small、4 執行緒。
3. 開始轉錄。上傳進度與轉錄進度分開顯示；載入模型／解碼時不顯示虛構百分比。
4. 完成後下載「會議整理用 MD」，自行交給 AI 整理。TXT 保留時間戳，原始 TXT 保留繁體轉換前文字。

轉錄期間即可直接修改已出現的語句，停止輸入約 0.6 秒後自動儲存；請確認「修訂已儲存於本機」。滑過語句會顯示前方／後方新增與刪除／復原，改過的句子另有還原原文；工作區也可在開頭新增。相同位置的多個新增句依建立順序排列。新辨識結果會持續追加，完成時保留正在編輯的欄位。重新整理或從歷史開啟會還原已儲存修訂，取消或失敗後也可繼續校稿。

複製、TXT、MD 及 SRT 使用修訂內容；「原始 TXT」始終保留模型原文，包含人工刪除的段落。新增句子的開始／結束秒數可以留空，TXT／MD 會標示「時間未設定」；匯出 SRT 前必須填齊，結束大於開始。新增時間由使用者核對，不會自動對齊音訊；既有辨識時間戳不因文字修改而改變。刪除的句子仍顯示為停用欄位，方便復原，但不會出現在修訂匯出中。

儲存失敗會顯示原因，可按「重試儲存」。切換紀錄、新建任務及修訂匯出前會等待儲存；失敗時保留編輯畫面。未儲存時離頁會由瀏覽器提示，仍強制離開或關閉服務可能遺失最後修改。多分頁不會即時同步，過期版本寫入會被拒絕；遇到衝突時先手動複製未儲存文字，再重新整理。人工修改不會即時回饋模型或加快推論。

修訂另存於 `data/jobs/<id>/revisions.json`，以原子替換保存，不改寫 `segments.jsonl`；備份任務時請一併保留兩者。舊任務無修訂檔時直接顯示原稿。修訂檔損毀時明確報錯，不以原稿冒充修訂稿；仍可下載原始 TXT。原始 TXT 不等待修訂儲存，遇到儲存失敗或版本衝突時也可獨立下載，未儲存的修改仍保留在畫面中。

轉錄中可按「暫停轉錄」。畫面先顯示等待，工作程序完成目前推論並保存已產生片段後，才顯示「已暫停轉錄」；此時按鈕改為「繼續轉錄」。暫停時可繼續編輯與匯出部分稿，也可取消；模型與解碼音訊仍占用記憶體，且仍保留唯一活動槽位，無法同時開始另一份轉錄。模型載入、解碼及任務結束後不提供此操作。

暫停不是立即中斷原生運算。等待超過 15 秒會提示仍在等待確認，這是提醒門檻，不是保證或自動取消時間。重新整理／重開瀏覽器會讀回後端暫停狀態，不自動繼續；關閉服務後，同一次推論無法接續，但可用下方的「從已保存位置續跑」從最後保存的片段接著轉錄。總耗時、活動時間及已確認暫停時間分開顯示，活動時間包含模型載入／解碼等非暫停時間；剩餘時間只在正常轉錄中估算，暫停期間停止估算。

已取消、中斷或失敗且已有片段的任務，可按「從已保存位置續跑」，並重新選擇同一個原始檔。服務重啟或任務結束時會刪除上傳副本，所以請保留原檔。續跑使用左側目前的模型、執行緒與裝置，可改用較快的模型，但前後兩段的模型會不同。來源核對方式如下：

- 檔案大小必須與原任務相同。
- 解碼後的音軌長度與原任務差距須在 1 秒內。
- 新任務在上傳時記錄 SHA-256，續跑時必須相符。
- 舊任務沒有指紋，只核對大小與時長，匯出檔會標示「未以指紋驗證」。

新片段接在原編號之後，時間軸照原檔；原稿與人工修訂都不改動。參考前文開啟時，會把已保存原文的結尾帶入提示。接縫處可能漏句或重複，TXT／MD 標頭會列出每次續跑的起點與模型，請回聽確認。總耗時、活動與暫停只計本次續跑，剩餘時間也依本次的速度估算。

工作區右上角的「清除工作區」只清空顯示，結果仍保留在本機歷史；左側選檔、設定及顯示模式都不變。沒有活動任務且目前結果已完成、失敗、取消或中斷時才能使用。清除後複製／匯出停用，可從歷史重新開啟；已開始的下載不受影響。清除不會刪除資料或釋放磁碟空間。

同分頁重新整理會保持空白，選取歷史或建立新任務後恢復預覽；一般新分頁仍會還原最近任務。若瀏覽器封鎖分頁儲存，本次清除仍有效，但重新整理可能恢復最近任務。

右上角可切換「跟隨系統／淺色模式／深色模式」，預設跟隨系統並即時回應系統外觀變更。手動選擇後會記住目前瀏覽器的偏好；更換瀏覽器或清除本站資料後回到跟隨系統。顯示模式不影響轉錄或匯出內容。

若會議有整段中文與整段英文交替，可試「中英交替（分段偵測，實驗）」；原本的「自動偵測」只從開頭判斷語言。分段偵測以模型音訊視窗運作，不保證逐句切換皆正確。若有連續重複，可在「進階辨識設定」關閉「參考前文」後重跑短樣本比較；可能影響用詞一致性。新設定會隨任務保存，TXT／MD 亦記載前文設定；舊任務維持原本設定，不自動重跑。

分段辨識（rolling）自 2026-11-10 起為預設：逐塊辨識，每塊預設約 600 秒，切在停頓處。記憶體不隨音檔總長成長，時長安全上限為 12 小時。此模式尚未完成長檔驗收（R3）；若要退回整段辨識，啟動前設定 `$env:WHISPER_SEGMENTATION="whole"` 再執行 `start.bat`。介面上的時長上限會依目前模式顯示。切點與時間調整會以白話摘要顯示在工作區。TXT／MD 標頭會註記切點數，並列出偵測到時間調整或強制切塊、需優先回聽的位置；區塊最後一段結尾超出切點 1 秒內屬正常的時間戳誤差，只自動截齊並計數，不列為警告。「未偵測到時間異常」只代表時間軸正常，不保證切點附近沒有漏字，重要段落仍請抽聽。

分段辨識另有兩項切點處理（v0.8.0 起預設開啟，參數在 `app/config.py`）：

- **切點後文參考**（`lookahead_sec`，預設 5 秒）：每塊多送切點後 5 秒音訊給模型參考，並開啟逐字時間戳；只保留中點在切點前的字，切點後的內容仍由下一塊負責。避免塊尾落在模型的補白處而自行生成文字（實錄中常見的「謝謝大家」「中文字幕」等）。逐字時間戳會增加辨識時間。
- **切點自動核對**（`cut_check_sec`，預設 15 秒）：每個切點完成後，把與切點前後 15 秒重疊的完整片段範圍單獨重新辨識一次（只帶引導句與術語、不帶前文），與接起來的結果比對文字，標點、空白與大小寫差異不計。出現以下任一情況即列為需回聽，並註明原因：
  - **生成或錯置**：接起來的某一段在核對版本中幾乎找不到（相符率低於 0.3）。
  - **漏句**：核對版本中段有連續 8 字以上不在接起來的稿中（頭尾不算，核對版本常多出範圍外一兩句）。
  - **重複**：相鄰片段相同，或稿中有 6 字以上相鄰重複而核對版本沒有（較短的重複多是講者口語本身）。

  都沒有時，TXT／MD 標頭註記「已自動核對一致」，不再要求回聽。不一致時，逐字稿會在該處附上核對版本，可比對後按「採用核對版本」：原段落標為刪除（可逐段復原），核對版本以人工新增語句的形式插入。每個切點約多辨識 30～60 秒音訊。核對版本本身也可能漏句或用字不同，因此會有誤報；同一模型兩次一致也不代表一定正確。判定規則依一場實錄的 9 個切點訂定（見[驗證紀錄](tasks/validation.md)），尚待更多錄音校準。續跑接縫不核對。
片段起點超出該塊音訊時，多為模型在塊尾補白處自行生成：這類片段在原始 TXT 中保留，修訂稿、MD、SRT 與複製則預設排除；逐字稿上會顯示為已刪除，回聽確認後可按「復原刪除」。

開發比較可執行以下指令，依序比較三組參數，輸出原文 JSONL、模型／音檔指紋與各組耗時到新目錄；不覆蓋既有資料，不下載模型。請先完成或取消 UI 中的轉錄，避免同時執行影響耗時。

```powershell
.\.venv\Scripts\python.exe scripts\benchmark_transcription.py temp\mixed_zh_en_5min.wav --output temp\quality-comparison
```

預設使用已準備的 large-v3-turbo／CPU INT8／8 執行緒，可用 `--model`、`--threads` 與 `--profiles baseline multilingual independent` 指定。三組依序僅變更分段偵測、前文參考；共用已載入模型與音訊，耗時不含載入及解碼，不等於 UI 任務總耗時或準確率。

提示詞比較可指定 `--profiles baseline no_prompt terms_only --terms "API GLT-123" --seed 42`：依序使用既有中文引導、無提示、僅術語提示，固定其他參數。`--terms` 只用於 terms_only，不將完整參考稿當成提示；各組提示仍限制在 200 tokens。`--seed` 可在每組開始前重設 CT2 隨機種子，並不保證跨電腦或不同硬體完全一致。

也可測試保留音高的語速變化（原速、0.9、0.85 倍），預設取前 70 秒、baseline 參數，每組重設相同隨機種子。使用 PyAV 內建 atempo，不需額外安裝 FFmpeg；輸出 WAV、原文及名義換算回原檔的時間戳。這是比較工具，尚未套用於 UI：

```powershell
.\.venv\Scripts\python.exe scripts\benchmark_speed.py temp\mixed_zh_en_5min.wav --output temp\speed-comparison
```

可用 `--start`、`--duration`、`--profile` 選擇區間及固定參數組。放慢會改變音訊長度與視窗邊界，不保證辨識改善；變速及模型本身也可能使時間戳偏移。

切點處理（後文參考 B、切點核對 C）可用實際錄音比較：依已完成的分段任務切點，每個切點裁出 200 秒片段，以 `block_sec=120` 重跑，切點搜尋視窗與原執行相同、會切在同一位置。可附上本工具匯出的 TXT／MD 作參考稿（例如 GPU 上的 Breeze 結果）：

```powershell
.\.venv\Scripts\python.exe scripts\benchmark_cuts.py extract 原始錄音.m4a --job <任務 ID> --reference 參考逐字稿.md --output temp\cuts
.\.venv\Scripts\python.exe scripts\benchmark_cuts.py run temp\cuts --model large-v3-turbo --threads 8
.\.venv\Scripts\python.exe scripts\benchmark_cuts.py run temp\cuts --model breeze-asr-25 --device cuda
.\.venv\Scripts\python.exe scripts\benchmark_cuts.py report temp\cuts
```

`run` 對每段跑 baseline（無後文參考）與 lookahead（後文 5 秒）兩組，兩組都做切點核對；已完成的結果會略過，可中斷後續跑。`--device cuda` 可加 `--compute-type int8_float16`（或 `float16`）與 `--device-index`，與其他比較工具一樣不自動回退，GPU 失敗時直接報錯。GPU 結果另存為 `<模型>-cuda`，不覆蓋 CPU 結果；報告會標示每組實際的裝置與精度。裁好的片段目錄可整個複製到 GPU 電腦上執行 `run` 與 `report`，不需要原始錄音或任務資料。`report` 輸出 `report.md`，並列原執行、參考稿與兩組在切點前後 20 秒的文字及核對結果。輸出含會議錄音與逐字稿，請放在 `temp/`。

檔案上限 4 GiB，使用第一條音軌。音軌上限：預設的分段辨識為 12 小時，整段辨識（`WHISPER_SEGMENTATION=whole`）為 180 分鐘。這些限制可在 `app/config.py` 調整；媒體編碼是否可解碼仍需實際檢查。專有名詞用來提示模型，不會強制替換；完整提示超過 200 tokens 會顯示縮短提示，字數不等於 token 數。

關閉或重新整理瀏覽器不會停止轉錄。停止服務請在啟動視窗按 **Ctrl+C**，通常需數秒清理；再次使用可重新啟動。8000 埠被其他服務占用時會報錯，不會把其他服務當成本工具。

正常 Ctrl+C 停止會顯示「本機逐字稿服務已停止」，不印 KeyboardInterrupt traceback。CMD 仍可能顯示 `Terminate batch job (Y/N)?`，這是批次檔的中斷確認，輸入 `Y` 即可結束；不是轉錄模型失敗。

若服務已在執行，直接開啟 `http://127.0.0.1:8000` 使用即可，不必重複執行啟動檔。`start.bat` 使用無 BOM 的 ASCII 與 CRLF 換行，Git 已設定批次檔保留 CRLF，避免 CMD 將編碼或換行解讀成指令。

### 家人或其他裝置連線（家用區網）

預設只限本機：服務只監聽 `127.0.0.1`，其他裝置連不到。要讓家人用手機或筆電的瀏覽器使用這台電腦，由管理者在這台電腦執行一次：

```powershell
.\.venv\Scripts\python.exe scripts\setup_lan.py
```

依提示設定家用密碼（至少 8 個字元），再重新啟動 `start.bat`。啟動視窗會列出可用網址，例如 `http://電腦名稱:8000` 或 `http://192.168.x.x:8000`。首次啟動時 Windows 防火牆會詢問，請只允許「私人網路」。

- 其他裝置第一次開啟會看到登入頁，輸入家用密碼後 30 天內不需再輸入，右上角可登出。這台電腦本身（`127.0.0.1`）不需密碼。
- 同一來源連續輸錯 5 次會暫停 60 秒。改密碼（重新執行 `setup_lan.py`）後，所有裝置須重新登入。
- 密碼只以雜湊值保存在 `data/lan.json`（不進 Git）。`--status` 顯示目前狀態，`--disable` 關閉區網、回到只限本機。
- 家中網路是 HTTP 明文傳輸，請只在信任的家用網路使用，不要在路由器開放 8000 埠到網際網路。在外面使用請透過 Tailscale 等 VPN 連回家；若用 Tailscale 名稱連線，請以 `--allow 名稱` 加入允許清單。
- 所有登入的人共用同一份歷史紀錄，可互相看到與刪除逐字稿；同一時間仍只能進行一個轉錄任務。
- 不要在這台電腦前面架反向代理：經由代理的連線看起來像本機，會略過密碼。

### 環境修復

若出現 `ModuleNotFoundError`（例如 `av.about`），可能是已安裝套件內的檔案缺失。一般 `uv sync` 可能認為版本已安裝而略過，需完整重裝。**先停止轉錄服務並確認工作程序退出**，避免 Windows 鎖住正在使用的 DLL，再執行：

```powershell
uv sync --locked --group dev --reinstall
.\start.bat
```

若本機保留本專案已下載的乾淨 `.uv-pristine` 快取，可改為離線重裝：

```powershell
uv sync --locked --offline --group dev --reinstall --cache-dir .uv-pristine --link-mode copy
```

不要在長檔轉錄中執行重裝。已有部分卸載失敗時，也應先確保程序停止，再重裝完整環境；不能只依安裝版本紀錄認定檔案完整。

## 首次安裝／重建環境（需要網路）

需要 Windows、Python **3.10.x**（目前驗證 3.10.11）及 uv。以專案目錄為工作目錄：

```powershell
uv sync --locked --group dev
.\.venv\Scripts\python.exe scripts\prepare_models.py --model small
```

首次模型準備會解析並記錄 repo commit，使用該固定 revision 下載至 `models/small`，驗證權重、tokenizer 與套件內 VAD，再寫入 `ready.json`。可指定已知 revision 重建同一模型：

```powershell
.\.venv\Scripts\python.exe scripts\prepare_models.py --model small --revision 536b0662742c02347bc0e980a01041f333bce120
```

需要其他模型時將 `--model` 改成 `base`、`medium`、`large-v3-turbo` 或 `breeze-asr-25`。模型準備期間請停止轉錄服務；不要同時更新正在使用的模型。日常 `start.bat` 不會執行安裝、更新或模型下載。

```powershell
.\.venv\Scripts\python.exe scripts\prepare_models.py --model large-v3-turbo
```

#### Breeze-ASR-25（台灣華語／中英夾雜）

```powershell
.\.venv\Scripts\python.exe scripts\prepare_models.py --model breeze-asr-25
```

[MediaTek Breeze-ASR-25](https://huggingface.co/MediaTek-Research/Breeze-ASR-25) 由 Whisper large-v2 微調，授權 Apache-2.0。官方只提供 transformers 格式，因此本工具使用社群的 CTranslate2 float16 轉檔 `SoybeanMilk/faster-whisper-Breeze-ASR-25`（約 3 GB）。本工具未自行轉檔；已確認另外兩份獨立轉檔的 `model.bin` 雜湊與此相同。

此模型參數量與 large-v2 相同（約 15 億），decoder 遠比 turbo 深，**在 CPU 上會非常慢**，建議搭配 NVIDIA GPU 使用。UI 選擇此模型且裝置為 CPU 或自動時會顯示提醒。在五分鐘合成中英測試音檔上，Breeze 的中文 CER 約 5%、英文 WER 約 1%，turbo 分別約 19% 和 61%（turbo 漏掉一半英文段落）。但 Breeze 在 CPU 上約需錄音長度的 4.7 倍時間，turbo 約 1.4 倍。詳見[驗證紀錄](tasks/validation.md)。尚未用真實會議錄音驗收。

UI 列出所有支援模型；未備妥的模型顯示「未準備」且不可選。新增模型支援的程式更新後，需停止／重新啟動服務並重新整理頁面。turbo 目前同樣使用 CPU INT8，不代表已加入 NVIDIA GPU 模式，也沒有本機加速倍數保證；長會議前先測短片段。

如果下載進度到 100% 後發生例外，先保留 `models/`，不要刪掉重新下載。檔案及 HF 下載來源紀錄齊全時，可完全離線比對雜湊、載入模型與 VAD，再標記可用：

```powershell
.\.venv\Scripts\python.exe scripts\prepare_models.py --model medium --verify-only
```

只在全部檢查通過後才寫入 `ready.json`；若版本不一致、缺少來源紀錄或雜湊不符，請再執行正常準備指令以重用／續傳既有下載，不能手動建立 ready.json 跳過驗證。`hf_xet` 未安裝的訊息代表改用一般 HTTP 下載，本身不是失敗原因；不必為了該提示額外安裝套件。

使用 PyAV 附帶的 FFmpeg 函式庫，無需安裝全域 FFmpeg。若原生 DLL 載入失敗，請檢查 64 位元 Python 與 Windows Microsoft Visual C++ 執行期；不要以忽略 DLL 錯誤或自動下載模型作為回退。

## 搬到完全離線的電腦

不建議直接複製 `.venv`，因為其中路徑可能綁定原電腦。先在相容的 Windows／Python 3.10 電腦準備 wheelhouse：

```powershell
uv export --locked --no-dev --format requirements-txt --output-file temp\requirements.offline.txt
python -m pip download --only-binary=:all: -r temp\requirements.offline.txt -d temp\wheelhouse
```

將程式碼、requirements.offline.txt、wheelhouse、完整 `models/small`（含 ready.json）及已備妥的 Python／uv 安裝工具複製到目標電腦。目標電腦建立自己的環境：

```powershell
uv venv --python 3.10
uv pip install --python .venv\Scripts\python.exe --no-index --find-links wheelhouse -r requirements.offline.txt
.\start.bat
```

此搬移流程尚須在目標電腦驗證；Windows VAD ONNX／onnxruntime DLL 來自套件，不在 Whisper 模型資料夾。少任何資產時應明確報錯，不連網補下載。

## 資料保存、取消與限制

- 原始來源檔案不會修改。上傳副本只放在 `data/jobs/<id>/media.upload`，任務結束後刪除。
- metadata 與逐段 JSONL 由主程序保存，再提供頁面顯示；重新啟動後可從歷史清單讀取。
- 取消先協作停止，必要時終止獨立工作程序。保留已保存片段，尚未傳回的內容可能遺失；不完整檔名有 `.partial`。
- 意外關閉服務後，下次啟動會清理殘留媒體、將活動任務標為 interrupted。恢復的是已保存結果，不會自動接續推論；需要時可手動「從已保存位置續跑」。
- 歷史結果保留到使用者在頁面確認刪除。`data/` 可能包含敏感會議資料，請依自己的保存需求清理；模型與資料均排除版本控制。
- 繁體轉換、VAD 與專有名詞提示不能保證辨識正確；英文型號、數字、否定詞及決議需人工核對。
- 新任務採保守繁體轉換（`s2t-conservative-v1`）：僅轉換簡體專用字，保留「只、后、干、里」等共用字，避免誤改既有繁體；不保證所有歧義詞都轉成預期寫法。既有結果不會自動重轉，仍可下載原始 TXT。
- 第一版不辨識說話者、不產生摘要、不自動呼叫外部 AI，也不保證 60 分鐘錄音的處理時間。
- SRT 允許零長度片段；若有非法時間只阻止 SRT 匯出，不影響 TXT／MD 保留內容。

## 開發與驗證

```powershell
uv run --no-sync pytest
uv run --no-sync ruff check .
uv run --no-sync ruff format --check .
node --check app/static/app.js

# Windows 程序驗證
uv run --no-sync pytest -m windows

# 需要本機 small 模型與語音檔；不自行下載
$env:WHISPER_TEST_AUDIO = 'D:\path\sample.wav'
uv run --no-sync pytest --real-model
```

一般測試封鎖外部連線，允許 Windows asyncio 所需的 loopback socket。真實模型測試以 PyAV 產生 MP4／AAC，再清空 PATH 執行辨識。沒有素材／模型會標記 skip，不能算通過真實辨識驗收。使用者語音與測試輸出放在忽略的 `temp/`，不提交錄音內容。

目前驗證結果、未完成項目及執行證據見 [tasks/validation.md](tasks/validation.md)；任務追蹤見 [tasks/todo.md](tasks/todo.md)。

### 固定五分鐘中英測試素材

Windows 已安裝繁體中文與英文語音時，可離線生成測試 WAV、對照文字與區塊時間／雜湊清單：

```powershell
.\.venv\Scripts\python.exe scripts\create_test_audio.py
```

輸出於 temp/mixed_zh_en_5min.wav、同名 .reference.txt 與 .json。音訊固定 300 秒、16 kHz／單聲道／PCM 16-bit，涵蓋術語、型號、數字、單位、否定與承諾語句；已存在的 WAV 不覆蓋。比較模型時固定使用同一音檔並記錄 SHA-256。

此素材是中文／英文兩種合成語音交替，不是自然多人會議，也不是精準說話者分離標註；數字口語讀法與參考文字需人工核對。通過合成測試不能取代 R01 等真實錄音驗收，所有音訊輸出維持排除 Git。
