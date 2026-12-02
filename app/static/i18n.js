"use strict";
(() => {
  const KEY = "local-transcript.lang";
  const COOKIE = "ui_lang";
  const SUPPORTED = ["zh-Hant", "en"];

  const MESSAGES = {
    "zh-Hant": {
      "skip.toWorkspace": "跳至逐字稿工作區",
      "page.title": "會議逐字稿 · 本機離線",
      "brand.title": "會議逐字稿",
      "badge.local": "本機離線",
      "badge.detail": " · CPU / GPU",
      "btn.logout": "登出",
      "ui.language": "介面語言",
      "ui.theme": "顯示模式",
      "theme.system": "跟隨系統",
      "theme.light": "淺色模式",
      "theme.dark": "深色模式",

      "setup.eyebrow": "開始一份新紀錄",
      "setup.heading": "新增轉錄",
      "setup.legend": "新增轉錄設定",
      "dropzone.prompt": "拖放會議錄音或影片",
      "dropzone.choose": "選擇檔案",
      "dropzone.empty": "尚未選擇檔案",
      "dropzone.formats": "MP4、MP3、WAV、M4A",
      "dropzone.maxPrefix": "最大 4 GiB／",
      "dropzone.trackSuffix": " · 第一條音軌",
      "setup.busyNote": "正在送出檔案，上傳完成前請勿關閉此頁。",
      "setup.note": "轉錄期間可關閉頁面，服務會繼續工作。停止整個服務請回啟動視窗按 Ctrl+C。",

      "section.meeting": "會議資訊",
      "form.nickname": "你的稱呼",
      "form.nicknameNote": "家人會看到",
      "form.nicknamePlaceholder": "例如：媽媽",
      "form.title": "會議名稱",
      "form.titlePlaceholder": "預設使用檔案名稱",
      "form.date": "會議日期",
      "form.optional": "選填",
      "form.participants": "已知與會者",
      "form.participantsPlaceholder": "不會自動辨識發言者",

      "section.recognition": "辨識設定",
      "form.language": "語言",
      "lang.zh": "中文（可混用英文）",
      "lang.en": "英文",
      "lang.ja": "日文",
      "lang.ko": "韓文",
      "lang.yue": "粵語（需 large-v3-turbo）",
      "lang.fr": "法文",
      "lang.de": "德文",
      "lang.es": "西班牙文",
      "lang.vi": "越南文",
      "lang.th": "泰文",
      "lang.auto": "自動偵測（開頭）",
      "lang.mixed": "多語交替（分段偵測，實驗）",
      "lang.moreGroup": "更多語言",
      "lang.showMore": "顯示更多語言",
      "lang.showLess": "收合其他語言",
      "lang.yueReset": "粵語需使用 large-v3-turbo，已改回中文。",
      "form.model": "模型",
      "model.checking": "檢查中…",
      "model.ready": "已準備",
      "model.unready": "未準備",
      "model.helpReady": "small 為預設；medium／large-v3-turbo／breeze-asr-25 請先以短片段比較品質、耗時與記憶體。breeze-asr-25 針對台灣華語與中英夾雜。",
      "model.helpMissing": "尚無可用模型。請先依 README 執行 prepare_models.py，再重新整理頁面。",
      "model.warnCpu": "{model} 在 CPU 上會非常慢（可能數倍於錄音長度），建議改用 NVIDIA GPU。",
      "model.warnAuto": "{model} 若找不到可用 GPU 而以 CPU 執行，會非常慢（可能數倍於錄音長度）。",
      "model.warnBreezeLang": "breeze-asr-25 主要針對台灣華語與中英夾雜微調；辨識其他語言建議改用 medium 或 large-v3-turbo。",
      "form.device": "運算裝置",
      "device.auto": "自動（優先 GPU）",
      "device.cpu": "CPU",
      "device.cuda": "NVIDIA GPU",
      "form.computeType": "GPU 精度",
      "compute.auto": "自動",
      "compute.int8_float16": "INT8 / FP16",
      "compute.float16": "FP16",
      "form.computeHint": "自動模式在首段產生前可回退 CPU；指定 GPU 失敗會回報。CPU 使用 INT8。",
      "form.terms": "專有名詞",
      "form.termsPlaceholder": "CyteSi、GLT、API、產品型號",
      "form.termsHint": "作為辨識提示，非強制替換。完整提示上限 200 tokens，過長會提示縮短。",
      "form.traditional": "保守簡轉繁，保留原始辨識文字供下載",
      "form.advanced": "進階辨識設定",
      "form.deviceIndex": "GPU 編號",
      "form.deviceIndexHint": "多張顯卡時指定編號，預設使用 0。",
      "form.threads": "CPU 執行緒",
      "form.previousContext": "參考前文，維持上下文連貫",
      "form.previousContextHint": "出現連續重複或語言切換後漏字時，可關閉後比較短樣本；可能影響用詞一致性。分段偵測以模型音訊視窗判斷語言，不保證每句切換皆正確。",

      "btn.start": "開始轉錄",
      "btn.queue": "加入排隊",
      "btn.uploading": "上傳中…",
      "btn.noModels": "尚無可用模型",

      "workspace.eyebrow": "逐字稿工作區",
      "workspace.title": "逐字稿",
      "btn.clearWorkspace": "清除工作區",
      "btn.continue": "從已保存位置續跑",
      "btn.pause": "暫停轉錄",
      "btn.resume": "繼續轉錄",
      "btn.pausing": "等待暫停…",
      "btn.resuming": "等待繼續…",
      "btn.cancel": "取消轉錄",

      "status.idle": "選擇檔案，開始第一份會議逐字稿。",
      "status.cleared": "工作區已清除，結果仍保留於本機歷史。",
      "status.deleted": "結果已刪除。",
      "status.uploading": "上傳中",
      "status.queued": "排隊中",
      "status.queuedPos": "排隊中 · 第 {pos} 位",
      "status.validating": "檢查媒體",
      "status.loading_model": "載入模型",
      "status.decoding": "解碼音軌",
      "status.transcribing": "轉錄中",
      "status.cancelling": "取消中",
      "status.completed": "已完成",
      "status.cancelled": "已取消（部分結果）",
      "status.failed": "失敗（部分結果）",
      "status.interrupted": "已中斷（部分結果）",
      "exec.pause_requested": "等待目前推論完成後暫停",
      "exec.paused": "已暫停轉錄",
      "exec.resume_requested": "繼續轉錄中…",

      "timing.idle": "模型載入與解碼期間不顯示估計百分比。",
      "timing.queued": "輪到時會自動開始；可以關閉此頁，稍後再回來查看。",
      "timing.progress": "已處理 {done} / {total}",
      "timing.remaining": " · 剩餘 {eta}",
      "timing.etaApprox": "約 {eta}",
      "timing.etaCalculating": "估算中…",
      "timing.etaPaused": "暫停估算",
      "timing.uploading": "上傳 {pct}%（與轉錄進度分開）",
      "timing.detail": "{scope}耗時 {elapsed} · 活動 {active} · 暫停 {paused}",
      "timing.scopeRun": "本次續跑",
      "timing.scopeTotal": "總",

      "pause.titleActive": "暫停會等待目前推論完成；不會立即中止原生運算。",
      "pause.titleInactive": "模型載入與解碼期間無法暫停。",
      "pause.pausedHint": "模型與音訊仍占用記憶體，可繼續校稿。關閉服務後無法接續。",
      "pause.waitingLong": "仍在等待工作程序確認；可取消轉錄，已保存文字不受影響。",
      "pause.waiting": "正在等待工作程序確認，已產生的片段會先保存。",
      "pause.continueHint": "可從已保存位置續跑：需重新選擇同一個原始檔，接縫附近請回聽確認。",

      "clear.hintBusy": "正在送出任務，請待上傳完成後再清除。",
      "clear.hintEmpty": "請先開啟一份已結束的紀錄。",
      "clear.hintRunning": "此任務尚未結束，暫時無法清除。",
      "clear.hintReady": "只清空顯示，歷史結果保留。",

      "queue.ownerPrefix": "{who}的",
      "queue.etaMinutes": "，約剩 {min} 分鐘",
      "queue.waitingCount": "；另有 {count} 個排隊中",
      "queue.hint": "目前正在處理{owner}「{name}」{left}{waiting}。現在送出會排在後面，輪到時自動開始；上傳完成後即可關閉此頁。",

      "run.details": "詳細資訊",
      "run.pending": "待確認",
      "run.info": "選擇 {chosen} · 實際 {actual} / {compute}{gpu}{model}{fallback}",
      "run.infoGpu": " · GPU {index}",
      "run.infoModel": " · 模型 {model}",
      "run.infoFallback": " · 回退原因：{reason}",
      "run.fallbackChip": "已回退 CPU，速度較慢",
      "run.submittedBy": "送出：{who}",

      "export.md": "下載會議整理用 MD",
      "btn.copy": "複製逐字稿",
      "export.more": "其他格式",
      "export.groupLabel": "其他匯出格式",
      "export.txtLabel": "TXT",
      "export.txtDesc": "修訂後純文字",
      "export.rawLabel": "原始 TXT",
      "export.rawDesc": "未修訂的辨識結果",
      "export.srtLabel": "SRT",
      "export.srtDesc": "字幕，含起訖時間",
      "export.noteDefault": "MD 已附 AI 整理指示 · 結果不會自動送至外部 AI · 重要術語與決議請回查",
      "export.noteQueued": "排隊中，開始轉錄後才會有內容。",
      "export.noteRunning": "轉錄進行中：下載內容只到 {pos}，完成後請再下載完整版。",
      "export.notePartial": "此紀錄未完成，匯出內容為部分結果。",
      "export.defaultFile": "逐字稿.{ext}",
      "msg.completed": "轉錄完成，可下載整理用 MD。",

      "search.label": "搜尋逐字稿",
      "search.placeholder": "搜尋逐字稿",
      "search.prev": "上一筆",
      "search.next": "下一筆",
      "search.count": "{count} 筆",
      "search.none": "沒有符合",
      "search.position": "{index} / {total} 筆",

      "btn.addFirst": "開頭新增語句",
      "btn.retrySave": "重試儲存",
      "btn.shortcuts": "鍵盤操作 ⓘ",
      "shortcuts.aria": "鍵盤快捷鍵說明",
      "shortcuts.title": "鍵盤快捷鍵",
      "shortcuts.searchLabel": "搜尋列",
      "shortcuts.next": "下一筆",
      "shortcuts.prev": "上一筆",
      "shortcuts.clear": "清除",
      "shortcuts.editorLabel": "逐字稿編輯",
      "shortcuts.move": "換句",
      "shortcuts.insertAfter": "後方新增",
      "shortcuts.exit": "離開",

      "save.saving": "儲存中…",
      "save.dirty": "等待儲存…",
      "save.saved": "修訂已儲存於本機",
      "save.loading": "載入修訂中…",
      "save.error": "尚未儲存：{msg}",
      "save.insertError": "新增失敗：{msg}",

      "notice.next": "下一個待確認",
      "notice.nextProgress": "下一個待確認（{index}/{total}）",
      "notice.details": "查看細節",
      "notice.reviewPrefix": "需回聽確認：{parts}",
      "notice.allConsistent": "切點自動核對：{count} 個全部一致",
      "notice.otherWarnings": "其他提醒 {count} 則",
      "notice.moreCount": "另 {count} 處",
      "notice.sep": "・",
      "notice.listSep": "、",
      "notice.chipTitleSingle": "{kinds}",
      "notice.chipTitleMulti": "{count} 處：{kinds}；再點一次跳到同時間的下一處",
      "notice.segLabel": "第 {id} 段",
      "reviewKind.excluded": "疑似模型生成，已排除",
      "reviewKind.adjusted": "時間已調整",
      "reviewKind.forced": "連續說話中強制切塊",
      "reviewKind.check": "切點核對不一致",
      "cutReason.generated": "可能有生成或錯置的文字",
      "cutReason.missing": "可能漏句",
      "cutReason.repeated": "可能重複",
      "cutReason.default": "不一致",

      "warn.durationMismatch": "續跑來源的實際音軌長度與原任務略有差異，請確認是同一檔案。",
      "warn.adjusted": "分段切點附近有 {count} 段時間超出區塊，已調整{excluded}。{times}請回聽確認。",
      "warn.adjustedExcluded": "；其中 {count} 段無對應音訊，已自動排除（可在逐字稿中復原）",
      "warn.adjustedTimes": "位置：{times}。",
      "warn.etc": " 等",
      "warn.forced": "有 {count} 處在連續說話中強制切塊：{times}，請回聽確認。",
      "warn.checks": "切點自動核對：{ok} 個一致{differ}。",
      "warn.checksDiffer": "；{count} 個不一致：{list}，逐字稿中已附上核對版本，可比對後採用",
      "warn.segmentMissing": "該段尚未載入或已不在目前逐字稿。",

      "transcript.colTime": "時間",
      "transcript.colText": "辨識內容",
      "transcript.regionLabel": "逐字稿預覽",
      "btn.jumpLatest": "↓ 跳到最新",

      "empty.idleTitle": "從一段錄音開始",
      "empty.idleBody": "完成一段，就會在這裡留下帶時間戳的文字。",
      "empty.clearedTitle": "工作區已清除",
      "empty.clearedBody": "結果仍保留於本機歷史，選取紀錄即可重新開啟。",
      "empty.deletedTitle": "結果已刪除",
      "empty.deletedBody": "請從本機歷史選擇其他紀錄。",

      "seg.inserted": "人工新增",
      "seg.ariaNew": "新增語句",
      "seg.ariaEdit": "修訂 {stamp} 語句",
      "seg.delete": "刪除語句",
      "seg.restoreDelete": "復原刪除",
      "seg.ariaDelete": "刪除 {stamp} 語句",
      "seg.ariaRestoreDelete": "復原刪除 {stamp} 語句",
      "seg.outsideNote": "此段起點超出分段音訊，可能是模型自行生成，已自動排除；回聽確認後可復原。",
      "seg.restoreOriginal": "還原原文",
      "seg.ariaRestoreOriginal": "還原 {stamp} 原文",
      "seg.addBefore": "前方新增",
      "seg.addAfter": "後方新增",
      "seg.ariaAdd": "在 {stamp} {action}語句",
      "seg.startSec": "開始秒數",
      "seg.endSec": "結束秒數",

      "cut.stamp": "切點 {time}",
      "cut.hint": "切點核對：{reasons}（整體相符 {score}%）：下面是 {start}～{end} 第 {first}～{last} 段的獨立重新辨識，請與上方逐字稿比對；兩者都可能有誤。",
      "cut.empty": "（重新辨識沒有文字：上方內容可能是模型自行生成，請回聽）",
      "cut.adopt": "採用核對版本",
      "cut.adopted": "已採用核對版本",
      "cut.copy": "複製核對版本",
      "cut.copied": "核對版本已複製。",
      "cut.copyFailed": "無法自動複製，請手動選取核對版本文字。",
      "cut.adoptPartialFailed": "採用核對版本未完成：{msg}",
      "cut.adoptPartialHint": "{failure}（已儲存的部分已顯示，可逐段復原）",

      "history.eyebrow": "保存在這台電腦",
      "history.heading": "本機歷史",
      "btn.refresh": "重新整理",
      "history.hint": "新任務會保留舊結果。下載位置由瀏覽器決定，可隨時刪除本機紀錄。",
      "history.empty": "建立任務後，紀錄會顯示在這裡。",
      "history.queuedPos": "排隊第 {pos} 位",
      "history.delete": "刪除",
      "history.deleteAria": "刪除「{title}」",
      "btn.loadMore": "載入更多",

      "confirm.defaultTitle": "確認操作",
      "confirm.cancel": "取消",
      "confirm.ok": "確認",
      "confirm.adoptTitle": "採用切點核對版本",
      "confirm.adoptBody": "以核對版本取代第 {first}～{last} 段？\n原段落會標為刪除，仍可逐段復原；新增的核對版本也可刪除。",
      "confirm.adoptBtn": "採用核對版本",
      "confirm.deleteTitle": "刪除本機紀錄",
      "confirm.deleteBody": "刪除「{title}」？原始錄影不受影響。",
      "confirm.deleteBtn": "刪除",
      "confirm.continueTitle": "從已保存位置續跑",
      "confirm.continueBody": "將從 {pos} 續跑「{title}」。\n使用目前左側設定：模型 {model}、{threads} 執行緒、裝置 {device}。\n接縫附近可能漏句或重複，完成後請回聽確認。",
      "confirm.continueBtn": "開始續跑",
      "confirm.cancelQueueTitle": "取消排隊",
      "confirm.cancelQueueBody": "{others}取消排隊？檔案會刪除，需要時請重新送出。",
      "confirm.cancelQueueBtn": "取消排隊",
      "confirm.cancelJobTitle": "取消轉錄",
      "confirm.cancelJobBody": "{others}取消這次轉錄？\n已轉出的文字會保留，之後可從已保存位置續跑。",
      "confirm.cancelJobBtn": "取消轉錄",
      "confirm.otherOwner": "這是 {owner} 送出的任務。\n",

      "copy.header": "狀態：{status}{incomplete}\n",
      "copy.incomplete": "（不完整）",
      "copy.timeUnset": "時間未設定",
      "copy.success": "逐字稿已複製。",
      "copy.failed": "無法自動複製，請選取預覽文字後按 Ctrl+C。",

      "msg.continueSizeMismatch": "檔案大小與原任務不同，請選擇原始檔「{name}」。",
      "msg.singleFileOnly": "請一次選擇一個檔案。",
      "msg.sseReconnecting": "連線中斷，正在重連；伺服器工作不受影響。",
      "msg.uploadFailed": "上傳失敗",
      "msg.uploadNetworkError": "上傳連線中斷。",
      "msg.uploadAborted": "上傳已中止。",
      "msg.serviceError": "本機服務回應異常。",

      "time.unknown": "未知",
      "unit.hours": "{n} 小時",
      "unit.minutes": "{n} 分鐘",

      "login.pageTitle": "登入 · 會議逐字稿",
      "login.heading": "會議逐字稿",
      "login.hint": "這台電腦的逐字稿服務需要家用密碼。密碼請向家中的管理者索取。",
      "login.passwordLabel": "家用密碼",
      "login.show": "顯示",
      "login.hide": "隱藏",
      "login.showAria": "顯示密碼",
      "login.hideAria": "隱藏密碼",
      "login.submit": "登入",
      "login.remember": "登入後 {days} 天內不需再輸入。",

      "errors.not_found": "找不到任務。",
      "errors.invalid_path": "任務路徑無效。",
      "errors.disk_full": "磁碟空間不足。",
      "errors.size_limit": "檔案超過允許的大小上限。",
      "errors.unsupported_file": "請選擇 MP4、MP3、WAV 或 M4A。",
      "errors.not_continuable": "只有已取消、中斷或失敗且有片段的任務可以續跑。",
      "errors.source_mismatch": "選擇的檔案與原任務不同，請確認是同一個原始檔。",
      "errors.upload_conflict": "此任務已開始上傳或已終止。",
      "errors.cancelled": "已取消。",
      "errors.control_unavailable": "只能暫停或繼續正在轉錄的任務。",
      "errors.control_pending": "請等待目前的暫停或繼續操作完成。",
      "errors.busy": "活動任務不可刪除。",
      "errors.json_limit": "設定內容過大。",
      "errors.invalid_json": "設定必須為有效 JSON。",
      "errors.content_type": "請求內容類型不正確。",
      "errors.invalid_parameter": "請檢查檔案、模型及設定參數。",
      "errors.upload_timeout": "上傳逾時。",
      "errors.size_mismatch": "收到的檔案大小與宣告不符。",
      "errors.upload_failed": "上傳中斷或磁碟寫入失敗。",
      "errors.invalid_revision": "修訂格式不正確或文字過長。",
      "errors.invalid_variant": "不支援的文字版本。",
      "errors.invalid_timestamp": "請填寫有效的起訖秒數（結束須大於開始）。",
      "errors.invalid_export": "不支援的匯出格式。",
      "errors.model_missing": "本機模型不完整，請先執行模型準備。",
      "errors.invalid_model": "模型無效或路徑不允許。",
      "errors.model_not_ready": "模型尚未通過離線準備驗證。",
      "errors.revision_corrupt": "修訂檔無法讀取，請保留檔案並檢查備份。",
      "errors.no_audio": "檔案沒有可辨識的音軌。",
      "errors.duration_limit": "音軌超過允許的時長。",
      "errors.decode_failed": "無法解碼音軌，可能損毀或編碼不支援。",
      "errors.empty_audio": "音軌沒有有效音訊。",
      "errors.prompt_limit": "專有名詞提示過長，請縮短至完整提示 200 tokens 以內。",
      "errors.vad_unavailable": "VAD 資產或 onnxruntime 無法載入，請重新準備套件環境。",
      "errors.cuda_unavailable": "無法使用 NVIDIA GPU，請檢查驅動與 GPU 執行環境。",
      "errors.cuda_compute": "此 GPU 不支援所選的精度設定。",
      "errors.cuda_oom": "GPU 顯存不足。",
      "errors.cuda_runtime": "GPU 推論執行失敗。",
      "errors.login_required": "請重新登入。",
      "errors.local_access": "請由本機工具頁面操作。",
      "errors.internal_error": "本機操作失敗，請檢查磁碟與環境。",
      "errors.language_unsupported": "粵語需使用 large-v3-turbo 模型。",
    },

    en: {
      "skip.toWorkspace": "Skip to transcript workspace",
      "page.title": "Meeting Transcript · Local Offline",
      "brand.title": "Meeting Transcript",
      "badge.local": "Local Offline",
      "badge.detail": " · CPU / GPU",
      "btn.logout": "Sign out",
      "ui.language": "Interface language",
      "ui.theme": "Appearance",
      "theme.system": "Follow system",
      "theme.light": "Light mode",
      "theme.dark": "Dark mode",

      "setup.eyebrow": "Start a new job",
      "setup.heading": "New Transcription",
      "setup.legend": "New transcription settings",
      "dropzone.prompt": "Drop audio or video here",
      "dropzone.choose": "Choose file",
      "dropzone.empty": "No file selected",
      "dropzone.formats": "MP4, MP3, WAV, M4A",
      "dropzone.maxPrefix": "Up to 4 GiB / ",
      "dropzone.trackSuffix": " · first audio track",
      "setup.busyNote": "Uploading file. Please keep this page open until upload completes.",
      "setup.note": "You can close this page during transcription; the service keeps running. Press Ctrl+C in the launcher window to stop the server.",

      "section.meeting": "Meeting Info",
      "form.nickname": "Your name",
      "form.nicknameNote": "Visible on LAN",
      "form.nicknamePlaceholder": "e.g. Alex",
      "form.title": "Meeting title",
      "form.titlePlaceholder": "Defaults to file name",
      "form.date": "Meeting date",
      "form.optional": "Optional",
      "form.participants": "Known participants",
      "form.participantsPlaceholder": "No automatic speaker diarization",

      "section.recognition": "Recognition Settings",
      "form.language": "Language",
      "lang.zh": "Chinese (Mandarin / mixed English)",
      "lang.en": "English",
      "lang.ja": "Japanese",
      "lang.ko": "Korean",
      "lang.yue": "Cantonese (requires large-v3-turbo)",
      "lang.fr": "French",
      "lang.de": "German",
      "lang.es": "Spanish",
      "lang.vi": "Vietnamese",
      "lang.th": "Thai",
      "lang.auto": "Auto-detect (from start)",
      "lang.mixed": "Multilingual (per-window, experimental)",
      "lang.moreGroup": "More languages",
      "lang.showMore": "Show more languages",
      "lang.showLess": "Show fewer languages",
      "lang.yueReset": "Cantonese requires large-v3-turbo; switched back to Chinese.",
      "form.model": "Model",
      "model.checking": "Checking…",
      "model.ready": "Ready",
      "model.unready": "Not ready",
      "model.helpReady": "small is the default. Test medium, large-v3-turbo, or breeze-asr-25 on a short clip first. breeze-asr-25 is tuned for Taiwanese Mandarin & English.",
      "model.helpMissing": "No models ready. Run scripts/prepare_models.py per README and refresh this page.",
      "model.warnCpu": "{model} is very slow on CPU (often several times slower than audio length). NVIDIA GPU is recommended.",
      "model.warnAuto": "If no GPU is available and {model} falls back to CPU, it will be very slow.",
      "model.warnBreezeLang": "breeze-asr-25 is tuned for Taiwanese Mandarin & English; consider medium or large-v3-turbo for other languages.",
      "form.device": "Compute device",
      "device.auto": "Auto (prefer GPU)",
      "device.cpu": "CPU",
      "device.cuda": "NVIDIA GPU",
      "form.computeType": "GPU precision",
      "compute.auto": "Auto",
      "compute.int8_float16": "INT8 / FP16",
      "compute.float16": "FP16",
      "form.computeHint": "Auto mode can fall back to CPU before the first segment; explicit GPU reports errors. CPU uses INT8.",
      "form.terms": "Proper nouns / terms",
      "form.termsPlaceholder": "CyteSi, GLT, API, product codes",
      "form.termsHint": "Used as recognition hints, not forced replacement. Full prompt limit is 200 tokens.",
      "form.traditional": "Conservative Simplified-to-Traditional Chinese (raw text stays downloadable)",
      "form.advanced": "Advanced settings",
      "form.deviceIndex": "GPU index",
      "form.deviceIndexHint": "Select GPU device index on multi-GPU systems (default 0).",
      "form.threads": "CPU threads",
      "form.previousContext": "Condition on previous text",
      "form.previousContextHint": "Try turning off on a short sample if repetitive loops or dropped lines after language switches occur; may affect terminology consistency.",

      "btn.start": "Start Transcription",
      "btn.queue": "Add to Queue",
      "btn.uploading": "Uploading…",
      "btn.noModels": "No Models Ready",

      "workspace.eyebrow": "Transcript Workspace",
      "workspace.title": "Transcript",
      "btn.clearWorkspace": "Clear Workspace",
      "btn.continue": "Resume from Saved Position",
      "btn.pause": "Pause",
      "btn.resume": "Resume",
      "btn.pausing": "Pausing…",
      "btn.resuming": "Resuming…",
      "btn.cancel": "Cancel",

      "status.idle": "Choose a file to start your first meeting transcript.",
      "status.cleared": "Workspace cleared. Results remain in local history.",
      "status.deleted": "Result deleted.",
      "status.uploading": "Uploading",
      "status.queued": "Queued",
      "status.queuedPos": "Queued · #{pos}",
      "status.validating": "Validating media",
      "status.loading_model": "Loading model",
      "status.decoding": "Decoding audio",
      "status.transcribing": "Transcribing",
      "status.cancelling": "Cancelling",
      "status.completed": "Completed",
      "status.cancelled": "Cancelled (partial)",
      "status.failed": "Failed (partial)",
      "status.interrupted": "Interrupted (partial)",
      "exec.pause_requested": "Waiting for current inference step to pause",
      "exec.paused": "Paused",
      "exec.resume_requested": "Resuming…",

      "timing.idle": "No percentage is shown while loading the model or decoding audio.",
      "timing.queued": "Starts automatically when its turn comes. You may close this page and check back later.",
      "timing.progress": "Processed {done} / {total}",
      "timing.remaining": " · {eta}",
      "timing.etaApprox": "~{eta} left",
      "timing.etaCalculating": "estimating time left…",
      "timing.etaPaused": "estimate paused",
      "timing.uploading": "Uploading {pct}% (separate from transcription)",
      "timing.detail": "{scope} elapsed {elapsed} · active {active} · paused {paused}",
      "timing.scopeRun": "Run",
      "timing.scopeTotal": "Total",

      "pause.titleActive": "Pause waits for the current inference batch to finish; native execution is not aborted mid-step.",
      "pause.titleInactive": "Cannot pause while loading the model or decoding audio.",
      "pause.pausedHint": "Model and audio stay in memory. You can still proofread; stopping the server ends this session.",
      "pause.waitingLong": "Still waiting for worker acknowledgment. You may cancel without losing saved segments.",
      "pause.waiting": "Waiting for worker acknowledgment; generated segments are saved first.",
      "pause.continueHint": "Resume available from saved position: select the exact original file and verify near the seam.",

      "clear.hintBusy": "Wait for the current upload to finish before clearing.",
      "clear.hintEmpty": "Open a finished transcript first.",
      "clear.hintRunning": "Cannot clear while this job is still active.",
      "clear.hintReady": "Clears the view only; local history is kept.",

      "queue.ownerPrefix": "{who}'s ",
      "queue.etaMinutes": " (~{min} min left)",
      "queue.waitingCount": "; {count} waiting in queue",
      "queue.hint": "Currently processing {owner}\"{name}\"{left}{waiting}. Submitting now queues behind it and starts automatically; you may close this page after upload.",

      "run.details": "Details",
      "run.pending": "pending",
      "run.info": "Selected {chosen} · actual {actual} / {compute}{gpu}{model}{fallback}",
      "run.infoGpu": " · GPU {index}",
      "run.infoModel": " · model {model}",
      "run.infoFallback": " · fallback: {reason}",
      "run.fallbackChip": "Fell back to CPU (slower)",
      "run.submittedBy": "By: {who}",

      "export.md": "Download Summary MD",
      "btn.copy": "Copy Transcript",
      "export.more": "Other formats",
      "export.groupLabel": "Other export formats",
      "export.txtLabel": "TXT",
      "export.txtDesc": "Edited plain text",
      "export.rawLabel": "Raw TXT",
      "export.rawDesc": "Unedited recognition output",
      "export.srtLabel": "SRT",
      "export.srtDesc": "Subtitles with timestamps",
      "export.noteDefault": "MD includes AI summary prompt · Never sent externally by this app · Verify terms & decisions",
      "export.noteQueued": "Queued. Export becomes available once transcription starts.",
      "export.noteRunning": "In progress: downloads only cover up to {pos}. Download again after completion.",
      "export.notePartial": "Incomplete job: exported files contain partial results only.",
      "export.defaultFile": "transcript.{ext}",
      "msg.completed": "Transcription complete. You can download Summary MD.",

      "search.label": "Search transcript",
      "search.placeholder": "Search transcript",
      "search.prev": "Previous match",
      "search.next": "Next match",
      "search.count": "{count} matches",
      "search.none": "No matches",
      "search.position": "{index} / {total}",

      "btn.addFirst": "Add at Start",
      "btn.retrySave": "Retry Save",
      "btn.shortcuts": "Shortcuts ⓘ",
      "shortcuts.aria": "Keyboard shortcuts",
      "shortcuts.title": "Keyboard Shortcuts",
      "shortcuts.searchLabel": "Search",
      "shortcuts.next": "next",
      "shortcuts.prev": "previous",
      "shortcuts.clear": "clear",
      "shortcuts.editorLabel": "Editor",
      "shortcuts.move": "move line",
      "shortcuts.insertAfter": "add below",
      "shortcuts.exit": "blur",

      "save.saving": "Saving…",
      "save.dirty": "Unsaved changes…",
      "save.saved": "Edits saved locally",
      "save.loading": "Loading edits…",
      "save.error": "Save failed: {msg}",
      "save.insertError": "Insert failed: {msg}",

      "notice.next": "Next to review",
      "notice.nextProgress": "Next to review ({index}/{total})",
      "notice.details": "View details",
      "notice.reviewPrefix": "Needs review: {parts}",
      "notice.allConsistent": "Cut auto-check: all {count} consistent",
      "notice.otherWarnings": "{count} other notices",
      "notice.moreCount": "{count} more",
      "notice.sep": " · ",
      "notice.listSep": ", ",
      "notice.chipTitleSingle": "{kinds}",
      "notice.chipTitleMulti": "{count} items ({kinds}); click again to jump to next at this time",
      "notice.segLabel": "Segment {id}",
      "reviewKind.excluded": "excluded (likely hallucinated)",
      "reviewKind.adjusted": "timestamp adjusted",
      "reviewKind.forced": "forced cut during speech",
      "reviewKind.check": "cut check mismatch",
      "cutReason.generated": "possible hallucination or misplacement",
      "cutReason.missing": "possible missing lines",
      "cutReason.repeated": "possible repetition",
      "cutReason.default": "mismatch",

      "warn.durationMismatch": "Resumed file duration differs slightly from the original job; verify it is the same file.",
      "warn.adjusted": "{count} segments near cuts exceeded block bounds and were adjusted{excluded}. {times}Please review audio.",
      "warn.adjustedExcluded": " ({count} outside block audio were auto-excluded; restorable inline)",
      "warn.adjustedTimes": "At: {times}. ",
      "warn.etc": " etc.",
      "warn.forced": "{count} forced cuts during continuous speech at {times}; please review audio.",
      "warn.checks": "Cut auto-check: {ok} consistent{differ}.",
      "warn.checksDiffer": "; {count} mismatched: {list} (check versions attached inline)",
      "warn.segmentMissing": "That segment is not loaded yet or is no longer in this transcript.",

      "transcript.colTime": "Time",
      "transcript.colText": "Transcript",
      "transcript.regionLabel": "Transcript preview",
      "btn.jumpLatest": "↓ Jump to latest",

      "empty.idleTitle": "Start with a recording",
      "empty.idleBody": "Timestamped segments appear here as each part completes.",
      "empty.clearedTitle": "Workspace cleared",
      "empty.clearedBody": "Results remain in local history. Select any record to reopen it.",
      "empty.deletedTitle": "Result deleted",
      "empty.deletedBody": "Select another record from local history.",

      "seg.inserted": "Manual entry",
      "seg.ariaNew": "New sentence",
      "seg.ariaEdit": "Edit segment at {stamp}",
      "seg.delete": "Delete",
      "seg.restoreDelete": "Restore",
      "seg.ariaDelete": "Delete segment at {stamp}",
      "seg.ariaRestoreDelete": "Restore segment at {stamp}",
      "seg.outsideNote": "Segment start fell outside block audio (likely model hallucination) and was excluded. Play audio to confirm before restoring.",
      "seg.restoreOriginal": "Revert",
      "seg.ariaRestoreOriginal": "Revert segment at {stamp} to original",
      "seg.addBefore": "Add above",
      "seg.addAfter": "Add below",
      "seg.ariaAdd": "{action} relative to {stamp}",
      "seg.startSec": "Start (s)",
      "seg.endSec": "End (s)",

      "cut.stamp": "Cut {time}",
      "cut.hint": "Cut check ({reasons}, {score}% similarity): independent re-recognition for {start}–{end} (segments {first}–{last}). Compare with the transcript above; either may contain errors.",
      "cut.empty": "(Re-recognition produced no speech: segments above may be hallucinated; check audio)",
      "cut.adopt": "Use checked version",
      "cut.adopted": "Checked version applied",
      "cut.copy": "Copy checked version",
      "cut.copied": "Checked version copied.",
      "cut.copyFailed": "Could not copy automatically. Please select and copy the text manually.",
      "cut.adoptPartialFailed": "Applying checked version failed partway: {msg}",
      "cut.adoptPartialHint": "{failure} (saved changes are shown and can be reverted per segment)",

      "history.eyebrow": "Saved on this computer",
      "history.heading": "Local History",
      "btn.refresh": "Refresh",
      "history.hint": "New jobs keep previous results. Downloads go to your browser folder; delete any record anytime.",
      "history.empty": "Jobs you create will appear here.",
      "history.queuedPos": "Queued #{pos}",
      "history.delete": "Delete",
      "history.deleteAria": "Delete \"{title}\"",
      "btn.loadMore": "Load more",

      "confirm.defaultTitle": "Confirm Action",
      "confirm.cancel": "Cancel",
      "confirm.ok": "Confirm",
      "confirm.adoptTitle": "Use Checked Version",
      "confirm.adoptBody": "Replace segments {first}–{last} with the checked version?\nOriginal segments will be marked deleted (reversible per segment), and the inserted block can also be deleted.",
      "confirm.adoptBtn": "Use Checked Version",
      "confirm.deleteTitle": "Delete Local Record",
      "confirm.deleteBody": "Delete \"{title}\"? Your original recording file is untouched.",
      "confirm.deleteBtn": "Delete",
      "confirm.continueTitle": "Resume from Saved Position",
      "confirm.continueBody": "Resume \"{title}\" from {pos}.\nUses current left-panel settings: model {model}, {threads} threads, device {device}.\nLines may be missed or repeated near the seam; review audio after completion.",
      "confirm.continueBtn": "Start Resume",
      "confirm.cancelQueueTitle": "Remove from Queue",
      "confirm.cancelQueueBody": "{others}Remove this queued job? Uploaded copy will be deleted.",
      "confirm.cancelQueueBtn": "Remove",
      "confirm.cancelJobTitle": "Cancel Transcription",
      "confirm.cancelJobBody": "{others}Cancel this transcription?\nSaved segments are kept and can be resumed later.",
      "confirm.cancelJobBtn": "Cancel Transcription",
      "confirm.otherOwner": "Submitted by {owner}.\n",

      "copy.header": "Status: {status}{incomplete}\n",
      "copy.incomplete": " (partial)",
      "copy.timeUnset": "Time unset",
      "copy.success": "Transcript copied.",
      "copy.failed": "Could not copy automatically. Select transcript text and press Ctrl+C.",

      "msg.continueSizeMismatch": "File size does not match the original job. Select \"{name}\".",
      "msg.singleFileOnly": "Please select one file at a time.",
      "msg.sseReconnecting": "Connection lost, reconnecting… Server work continues unaffected.",
      "msg.uploadFailed": "Upload failed",
      "msg.uploadNetworkError": "Upload connection interrupted.",
      "msg.uploadAborted": "Upload aborted.",
      "msg.serviceError": "Local server returned an unexpected error.",

      "time.unknown": "Unknown",
      "unit.hours": "{n} h",
      "unit.minutes": "{n} min",

      "login.pageTitle": "Sign in · Meeting Transcript",
      "login.heading": "Meeting Transcript",
      "login.hint": "This host requires a family password for home-network access. Ask the host administrator.",
      "login.passwordLabel": "Family password",
      "login.show": "Show",
      "login.hide": "Hide",
      "login.showAria": "Show password",
      "login.hideAria": "Hide password",
      "login.submit": "Sign in",
      "login.remember": "Stay signed in for {days} days.",

      "errors.not_found": "Job not found.",
      "errors.invalid_path": "Invalid job path.",
      "errors.disk_full": "Insufficient disk space.",
      "errors.size_limit": "File exceeds the maximum allowed size.",
      "errors.unsupported_file": "Please choose an MP4, MP3, WAV, or M4A file.",
      "errors.not_continuable": "Only cancelled, interrupted, or failed jobs with saved segments can be resumed.",
      "errors.source_mismatch": "Selected file does not match the original recording.",
      "errors.upload_conflict": "Upload already started or job has terminated.",
      "errors.cancelled": "Cancelled.",
      "errors.control_unavailable": "Can only pause or resume an actively transcribing job.",
      "errors.control_pending": "Please wait for the pending pause/resume request.",
      "errors.busy": "Active jobs cannot be deleted.",
      "errors.json_limit": "Request payload is too large.",
      "errors.invalid_json": "Request body must be valid JSON.",
      "errors.content_type": "Unsupported request Content-Type.",
      "errors.invalid_parameter": "Invalid file, model, or settings parameter.",
      "errors.upload_timeout": "Upload timed out.",
      "errors.size_mismatch": "Uploaded byte size does not match expected size.",
      "errors.upload_failed": "Upload interrupted or disk write failed.",
      "errors.invalid_revision": "Invalid revision payload or text too long.",
      "errors.invalid_variant": "Unsupported text variant.",
      "errors.invalid_timestamp": "Enter valid start and end seconds (end must exceed start).",
      "errors.invalid_export": "Unsupported export format.",
      "errors.model_missing": "Local model files are incomplete; run model preparation first.",
      "errors.invalid_model": "Invalid or disallowed model.",
      "errors.model_not_ready": "Model has not passed offline readiness verification.",
      "errors.revision_corrupt": "Revision file is unreadable; keep the file and check backups.",
      "errors.no_audio": "No recognizable audio track found in file.",
      "errors.duration_limit": "Audio duration exceeds the allowed limit.",
      "errors.decode_failed": "Failed to decode audio track (corrupt or unsupported codec).",
      "errors.empty_audio": "Audio track contains no usable audio.",
      "errors.prompt_limit": "Proper-noun prompt exceeds the 200-token limit. Please shorten it.",
      "errors.vad_unavailable": "VAD assets or onnxruntime failed to load; reinstall the environment.",
      "errors.cuda_unavailable": "NVIDIA GPU is unavailable; check drivers and CUDA libraries.",
      "errors.cuda_compute": "This GPU does not support the selected compute precision.",
      "errors.cuda_oom": "Insufficient GPU memory (VRAM).",
      "errors.cuda_runtime": "GPU inference failed.",
      "errors.login_required": "Please sign in again.",
      "errors.local_access": "Access from the local tool page only.",
      "errors.internal_error": "Local operation failed; check disk space and environment.",
      "errors.language_unsupported": "Cantonese requires the large-v3-turbo model.",
    },
  };

  function normalize(value) {
    if (!value) return null;
    if (SUPPORTED.includes(value)) return value;
    const lower = String(value).toLowerCase();
    if (lower.startsWith("en")) return "en";
    if (lower.startsWith("zh")) return "zh-Hant";
    return null;
  }

  function detectDefault() {
    const nav = typeof navigator !== "undefined" ? navigator.language : "";
    if (!nav) return "zh-Hant";
    return String(nav).toLowerCase().startsWith("zh") ? "zh-Hant" : "en";
  }

  let current = null;
  try {
    current = normalize(typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null);
  } catch { /* 儲存被封鎖仍可切換。 */ }
  if (!current) current = detectDefault();

  const listeners = new Set();

  function writeCookie(lang) {
    try {
      if (typeof document !== "undefined" && typeof document.cookie === "string") {
        document.cookie = `${COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
      }
    } catch { /* 忽略不可寫入 cookie 的環境。 */ }
  }

  function syncHtmlLang(lang) {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = lang;
    }
  }

  function t(key, vars = {}) {
    const table = MESSAGES[current] || MESSAGES["zh-Hant"];
    let template = Object.hasOwn(table, key) ? table[key] : MESSAGES["zh-Hant"][key];
    if (template === undefined) return key;
    return String(template).replace(/\{(\w+)\}/g, (_, name) =>
      Object.hasOwn(vars, name) && vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : ""
    );
  }

  function errorText(code, fallback) {
    if (current === "zh-Hant" && fallback) return fallback;
    if (code) {
      const key = `errors.${code}`;
      const table = MESSAGES[current] || MESSAGES["zh-Hant"];
      if (Object.hasOwn(table, key)) return table[key];
    }
    return fallback || t("msg.serviceError");
  }

  function formatDate(value) {
    const date = new Date(value);
    try {
      if (typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") {
        return new Intl.DateTimeFormat(current, { dateStyle: "short", timeStyle: "medium" }).format(date);
      }
    } catch { /* 退回原生字串。 */ }
    return date.toLocaleString();
  }

  function applyDOM(root = typeof document !== "undefined" ? document : null) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    syncHtmlLang(current);
    root.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
    });
    root.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
      el.setAttribute("aria-label", t(el.dataset.i18nAriaLabel));
    });
    root.querySelectorAll("[data-i18n-title]").forEach((el) => {
      el.setAttribute("title", t(el.dataset.i18nTitle));
    });
    // <optgroup> 的名稱在 label 屬性，不能用 textContent（會清掉底下的選項）。
    root.querySelectorAll("[data-i18n-label]").forEach((el) => {
      el.setAttribute("label", t(el.dataset.i18nLabel));
    });
    const control = typeof document !== "undefined" ? document.getElementById?.("uiLang") : null;
    if (control) control.value = current;
  }

  function setLang(lang, { persist = true } = {}) {
    const next = normalize(lang) || "zh-Hant";
    current = next;
    syncHtmlLang(current);
    if (persist) {
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(KEY, current);
      } catch { /* 僅本次頁面套用。 */ }
      writeCookie(current);
    }
    applyDOM();
    for (const fn of listeners) fn(current);
    return current;
  }

  syncHtmlLang(current);

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (event) => {
      if (event.key !== KEY && event.key !== null) return;
      const next = event.key === null ? detectDefault() : normalize(event.newValue) || detectDefault();
      if (next !== current) setLang(next, { persist: false });
    });
  }

  function bind() {
    applyDOM();
    const control = typeof document !== "undefined" ? document.getElementById?.("uiLang") : null;
    if (!control) return;
    control.value = current;
    control.addEventListener?.("change", () => setLang(control.value));
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bind, { once: true });
    } else {
      bind();
    }
  }

  globalThis.I18N = {
    supported: SUPPORTED,
    messages: MESSAGES,
    getLang: () => current,
    setLang,
    t,
    errorText,
    formatDate,
    applyDOM,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
