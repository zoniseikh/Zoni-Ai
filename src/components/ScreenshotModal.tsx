import React, { useState, useRef, useEffect } from 'react';
import {
  Camera,
  X,
  Download,
  Share2,
  Sparkles,
  ShieldAlert,
  Loader2,
  MousePointerClick,
  RefreshCw,
  Upload,
  Check,
} from 'lucide-react';
import { SupportedLanguage } from '../types';
import {
  captureNativeScreenSnapshot,
  getNativeAndroidBridge,
  saveNativeScreenshotToGallery,
  shareNativeScreenshot,
} from '../utils/androidBridge';
import { buildApiUrl, buildBackendAuthHeaders, getGeminiApiKeyForRequest } from '../utils/apiConfig';

interface ScreenshotModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeLanguage: SupportedLanguage;
  strictAnswerMode: boolean;
  initialImageBase64?: string;
  initialVisibleText?: string;
  onTriggerClickElement?: (targetLabel: string) => void;
  onSpeakSummary?: (text: string) => void;
}

const QUICK_PROMPTS: Record<SupportedLanguage, Array<{ label: string; prompt: string }>> = {
  'bn-BD': [
    { label: 'স্ক্রিনে কী আছে?', prompt: 'আমার স্ক্রিনে কী আছে? প্রধান বাটন ও লেখাগুলো সংক্ষেপে বলো।' },
    { label: 'Settings বাটন খুঁজো', prompt: 'Where is the Settings button on this screen?' },
    { label: 'WhatsApp Delete খুঁজো', prompt: 'Find the WhatsApp delete button or visible chat actions on this screen.' },
  ],
  'hi-IN': [
    { label: 'स्क्रीन पर क्या है?', prompt: 'मेरी स्क्रीन पर क्या है? मुख्य बटन और टेक्स्ट संक्षेप में बताएं।' },
    { label: 'Settings बटन खोजें', prompt: 'Where is the Settings button on this screen?' },
    { label: 'WhatsApp Delete खोजें', prompt: 'Find the WhatsApp delete button on this screen.' },
  ],
  'en-US': [
    { label: 'What is on my screen?', prompt: 'What is on my screen? List the main visible buttons and text concisely.' },
    { label: 'Where is Settings?', prompt: 'Where is the Settings button on this screen?' },
    { label: 'Find WhatsApp Delete', prompt: 'Find the WhatsApp delete button on this screen.' },
  ],
};

export const ScreenshotModal: React.FC<ScreenshotModalProps> = ({
  isOpen,
  onClose,
  activeLanguage,
  strictAnswerMode,
  initialImageBase64 = '',
  initialVisibleText = '',
  onTriggerClickElement,
  onSpeakSummary,
}) => {
  const [imageBase64, setImageBase64] = useState(initialImageBase64);
  const [visibleText, setVisibleText] = useState(initialVisibleText);
  const [question, setQuestion] = useState('');
  const [analysisText, setAnalysisText] = useState('');
  const [detectedElements, setDetectedElements] = useState<string[]>([]);
  const [isCapturing, setIsCapturing] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialImageBase64) setImageBase64(initialImageBase64);
    if (initialVisibleText) setVisibleText(initialVisibleText);
  }, [initialImageBase64, initialVisibleText]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isNative = Boolean(getNativeAndroidBridge());

  const handleCaptureScreen = async () => {
    setStatusNotice(null);
    setAnalysisText('');
    setDetectedElements([]);
    setIsCapturing(true);

    try {
      const bridge = getNativeAndroidBridge();
      if (bridge) {
        const isActive = bridge.isScreenCaptureActive ? Boolean(bridge.isScreenCaptureActive()) : false;
        if (!isActive && bridge.requestScreenCaptureConsent) {
          bridge.requestScreenCaptureConsent();
          setStatusNotice({
            ok: true,
            text:
              activeLanguage === 'bn-BD'
                ? 'স্ক্রিন ক্যাপচার পারমিশন (MediaProjection) চালু করুন, তারপর আবার Capture চাপুন।'
                : 'Grant Android Screen Capture (MediaProjection) permission, then tap Capture again.',
          });
          setIsCapturing(false);
          return;
        }
        const snap = captureNativeScreenSnapshot();
        if (snap.imageBase64) {
          setImageBase64(snap.imageBase64);
          setVisibleText(snap.visibleText || '');
          setStatusNotice({
            ok: true,
            text:
              activeLanguage === 'bn-BD'
                ? 'স্ক্রিনশট ক্যাপচার সম্পন্ন হয়েছে।'
                : 'Screenshot captured via Android MediaProjection.',
          });
        } else {
          setStatusNotice({
            ok: false,
            text:
              snap.error ||
              'Could not capture screen. Protected (FLAG_SECURE) screens cannot be captured.',
          });
        }
      } else if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 5 },
          audio: false,
        });
        try {
          const video = document.createElement('video');
          video.srcObject = stream;
          video.muted = true;
          await video.play();
          await new Promise((r) => setTimeout(r, 150));
          const canvas = document.createElement('canvas');
          const scale = Math.min(1, 1280 / Math.max(video.videoWidth || 1280, video.videoHeight || 720));
          canvas.width = Math.max(320, Math.round((video.videoWidth || 1280) * scale));
          canvas.height = Math.max(240, Math.round((video.videoHeight || 720) * scale));
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          const rawB64 = dataUrl.split(',')[1] || '';
          setImageBase64(rawB64);
          setStatusNotice({
            ok: true,
            text:
              activeLanguage === 'bn-BD'
                ? 'স্ক্রিন ফ্রেম ক্যাপচার করা হয়েছে।'
                : 'Screen frame captured cleanly.',
          });
        } finally {
          stream.getTracks().forEach((t) => t.stop());
        }
      } else {
        setStatusNotice({
          ok: false,
          text: 'Screen capture is unavailable in this browser. Upload an image below or run inside Android APK.',
        });
      }
    } catch (err: any) {
      setStatusNotice({
        ok: false,
        text: err?.message || 'Screen capture was cancelled or blocked.',
      });
    } finally {
      setIsCapturing(false);
    }
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const rawB64 = result.includes('base64,') ? result.split('base64,')[1] : result;
      if (rawB64) {
        setImageBase64(rawB64);
        setStatusNotice({ ok: true, text: `Loaded "${file.name}" for Gemini Vision analysis.` });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSave = () => {
    if (!imageBase64) return;
    if (isNative) {
      const res = saveNativeScreenshotToGallery(imageBase64);
      setStatusNotice({
        ok: res.success,
        text: res.success ? res.message || 'Screenshot saved to Gallery.' : res.error || 'Save failed.',
      });
      return;
    }
    const link = document.createElement('a');
    link.href = `data:image/jpeg;base64,${imageBase64}`;
    link.download = `ZoniAI_Screenshot_${Date.now()}.jpg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setStatusNotice({ ok: true, text: 'Screenshot downloaded as JPEG.' });
  };

  const handleShare = async () => {
    if (!imageBase64) return;
    if (isNative) {
      const res = shareNativeScreenshot(imageBase64);
      setStatusNotice({
        ok: res.success,
        text: res.success ? res.message || 'Opened Android Share Sheet.' : res.error || 'Share failed.',
      });
      return;
    }
    try {
      const blob = await fetch(`data:image/jpeg;base64,${imageBase64}`).then((r) => r.blob());
      const file = new File([blob], `zoni_screenshot_${Date.now()}.jpg`, { type: 'image/jpeg' });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title: 'ZONI AI Screenshot', files: [file] });
        setStatusNotice({ ok: true, text: 'Screenshot shared.' });
      } else {
        handleSave();
      }
    } catch {
      setStatusNotice({ ok: false, text: 'Share cancelled or unsupported on this browser.' });
    }
  };

  const handleAnalyze = async (customPrompt?: string) => {
    const q = (customPrompt ?? question).trim() || 'What is on my screen? Identify key visible buttons and text.';
    if (!imageBase64 && !visibleText) {
      setStatusNotice({ ok: false, text: 'Capture or upload a screenshot first.' });
      return;
    }
    setIsAnalyzing(true);
    setStatusNotice(null);

    try {
      const byokKey = getGeminiApiKeyForRequest();
      const headers: Record<string, string> = buildBackendAuthHeaders({
        'Content-Type': 'application/json',
      });
      if (byokKey) headers['x-gemini-api-key'] = byokKey;

      const resp = await fetch(buildApiUrl('/api/screen/analyze'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64,
          visibleText,
          question: q,
          lang: activeLanguage,
          strictAnswerMode,
          includeDetectedElements: true,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.reply) {
        setStatusNotice({
          ok: false,
          text: data?.error || 'Could not analyze screen with Gemini Vision.',
        });
      } else {
        setAnalysisText(String(data.reply));
        if (Array.isArray(data.detectedElements)) {
          setDetectedElements(data.detectedElements.filter((x: unknown) => typeof x === 'string' && x.trim()).slice(0, 8));
        } else {
          setDetectedElements([]);
        }
        onSpeakSummary?.(String(data.reply));
      }
    } catch (err: any) {
      setStatusNotice({
        ok: false,
        text: err?.message || 'Network error while contacting Gemini Vision.',
      });
    } finally {
      setIsAnalyzing(false);
    }
  };

  const quickList = QUICK_PROMPTS[activeLanguage] || QUICK_PROMPTS['en-US'];

  return (
    <div
      className="zoni-modal-backdrop bg-black/80 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="zoni-screenshot-modal-title"
    >
      <div className="zoni-modal-card max-w-2xl bg-slate-950 border-2 border-cyan-500/45 rounded-2xl shadow-[0_0_55px_rgba(6,182,212,0.28)]">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between p-4 border-b border-cyan-500/20 bg-slate-900/75">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-cyan-950/80 border border-cyan-400/50 flex items-center justify-center text-cyan-300">
              <Camera className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
                id="zoni-screenshot-modal-title"
                className="font-sci-fi text-sm font-bold tracking-wider text-cyan-100 uppercase truncate"
              >
                ZONI SCREENSHOT &amp; LIVE VISION
              </h3>
              <p className="text-[11px] font-hud text-cyan-300/75 truncate">
                Capture · Save · Share · Gemini Screen Intelligence
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Screenshot Panel"
            className="p-1.5 rounded-lg border border-cyan-500/30 text-cyan-400 hover:bg-cyan-950/50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="zoni-modal-scroll p-4 space-y-4">
          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isCapturing}
              onClick={handleCaptureScreen}
              className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-600 to-pink-600 hover:from-cyan-500 hover:to-pink-500 text-white text-xs font-hud font-bold tracking-wider flex items-center gap-1.5 disabled:opacity-60"
            >
              {isCapturing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
              <span>{imageBase64 ? 'RE-CAPTURE' : 'CAPTURE SCREEN'}</span>
            </button>

            <button
              type="button"
              disabled={!imageBase64}
              onClick={handleSave}
              className="px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-300 text-xs font-hud font-bold flex items-center gap-1.5 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>SAVE</span>
            </button>

            <button
              type="button"
              disabled={!imageBase64}
              onClick={handleShare}
              className="px-3 py-2 rounded-xl border border-cyan-500/40 bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-200 text-xs font-hud font-bold flex items-center gap-1.5 disabled:opacity-40"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>SHARE</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-2 rounded-xl border border-slate-700 bg-slate-900/70 hover:border-cyan-500/40 text-slate-300 text-xs font-hud flex items-center gap-1.5 ml-auto"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>UPLOAD IMAGE</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleUploadImage}
              className="hidden"
            />
          </div>

          {statusNotice && (
            <div
              className={`p-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                statusNotice.ok
                  ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
                  : 'bg-rose-950/35 border-rose-500/40 text-rose-200'
              }`}
            >
              {statusNotice.ok ? (
                <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{statusNotice.text}</span>
            </div>
          )}

          {/* Preview Box */}
          <div className="rounded-xl border border-cyan-500/25 bg-slate-900/70 overflow-hidden min-h-[180px] flex items-center justify-center">
            {imageBase64 ? (
              <img
                src={`data:image/jpeg;base64,${imageBase64}`}
                alt="Captured screen preview"
                className="w-full max-h-[300px] object-contain bg-black"
              />
            ) : (
              <div className="p-6 text-center space-y-2">
                <Camera className="w-8 h-8 text-cyan-500/50 mx-auto" />
                <p className="text-xs text-slate-400 font-hud">
                  {activeLanguage === 'bn-BD'
                    ? 'স্ক্রিনশট প্রিভিউ দেখতে CAPTURE SCREEN চাপুন। ব্যাংকিং বা FLAG_SECURE স্ক্রিন সুরক্ষার কারণে ব্লক থাকবে।'
                    : 'Tap CAPTURE SCREEN to preview, save, share, or analyze with Gemini Vision. Protected FLAG_SECURE screens are respected.'}
                </p>
              </div>
            )}
          </div>

          {/* Ask Gemini Vision */}
          <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-900/60 border border-pink-500/25">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-hud font-bold text-pink-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-pink-400" />
                <span>ANALYZE WITH GEMINI VISION</span>
              </span>
              {strictAnswerMode && (
                <span className="text-[10px] font-mono text-cyan-300">STRICT ANSWER ON</span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {quickList.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={isAnalyzing || (!imageBase64 && !visibleText)}
                  onClick={() => {
                    setQuestion(item.prompt);
                    void handleAnalyze(item.prompt);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-cyan-500/30 bg-slate-950/70 hover:border-pink-400 text-[11px] text-cyan-200 font-hud disabled:opacity-40"
                >
                  {item.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAnalyze();
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={
                  activeLanguage === 'bn-BD'
                    ? 'জিজ্ঞেস করুন (যেমন: Settings বাটন কোথায়?)'
                    : 'Ask about this screen (e.g., Where is the delete button?)...'
                }
                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-500/30 text-xs text-cyan-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                disabled={isAnalyzing || (!imageBase64 && !visibleText)}
                className="px-3.5 py-2 rounded-xl bg-pink-600 hover:bg-pink-500 text-white text-xs font-hud font-bold flex items-center gap-1.5 disabled:opacity-40"
              >
                {isAnalyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>ANALYZE</span>
              </button>
            </form>

            {analysisText && (
              <div className="p-3 rounded-xl bg-slate-950/90 border border-cyan-500/30 text-xs text-cyan-100 leading-relaxed whitespace-pre-wrap">
                {analysisText}
              </div>
            )}

            {detectedElements.length > 0 && onTriggerClickElement && (
              <div className="space-y-1.5 pt-1">
                <span className="text-[10px] font-mono text-slate-400 uppercase block">
                  DETECTED VISIBLE CONTROLS (TAP TO CLICK):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {detectedElements.map((el) => (
                    <button
                      key={el}
                      type="button"
                      onClick={() => onTriggerClickElement(el)}
                      className="px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-200 text-[11px] font-hud flex items-center gap-1"
                    >
                      <MousePointerClick className="w-3 h-3 text-emerald-400" />
                      <span>{el}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
