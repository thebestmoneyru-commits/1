import React, { useEffect, useMemo, useState } from "react";
import { Check, Clipboard, ChevronDown, ChevronUp, Sparkles, Trash2 } from "lucide-react";
import {
  compileUniversalPrompt,
  EMPTY_UPC_FORM,
  type UPCForm,
  type UPCDomain,
  type UPCStrategy,
} from "../utils/upcPromptCompiler";

const domainOptions: Array<{ value: UPCDomain; label: string }> = [
  { value: "software/code", label: "Разработка / код" },
  { value: "data", label: "Данные" },
  { value: "business", label: "Бизнес" },
  { value: "marketing", label: "Маркетинг" },
  { value: "legal", label: "Право" },
  { value: "medical", label: "Медицина" },
  { value: "finance", label: "Финансы" },
  { value: "education", label: "Образование" },
  { value: "operations", label: "Операции / процессы" },
  { value: "other", label: "Другое" },
];

const strategyOptions: Array<{ value: UPCStrategy; label: string }> = [
  { value: "ANALYTICAL", label: "Аналитическая" },
  { value: "CREATIVE", label: "Творческая" },
  { value: "ENGINEERING", label: "Инженерная" },
  { value: "PLANNING", label: "Планирование" },
  { value: "TEACHING", label: "Обучение" },
  { value: "NEGOTIATION", label: "Переговоры" },
  { value: "DATA", label: "Работа с данными" },
];

const STORAGE_KEY = "promptgpt_upc_draft_v1";
const SESSION_KEY = "promptgpt_upc_session_draft_v1";
const PERSIST_KEY = "promptgpt_upc_persist_enabled_v1";

const mainFields: Array<{ key: keyof UPCForm; label: string; placeholder: string; rows: number }> = [
  { key: "task", label: "TASK — что нужно получить", placeholder: "Например: подготовить проверенный доклад на тему...", rows: 3 },
  { key: "context", label: "CONTEXT — ситуация и аудитория", placeholder: "Для кого результат, где и как он будет использоваться...", rows: 3 },
  { key: "constraints", label: "CONSTRAINTS — ограничения", placeholder: "Объём, сроки, язык, тон, запреты, требования к источникам...", rows: 3 },
  { key: "outputShape", label: "OUTPUT_SHAPE — формат результата", placeholder: "Например: доклад 1200 слов с подзаголовками и ссылками в квадратных скобках...", rows: 2 },
  { key: "qualityBar", label: "QUALITY_BAR — что значит идеально", placeholder: "Точность, глубина, практичность, стиль, критерии качества...", rows: 2 },
];

const advancedFields: Array<{ key: keyof UPCForm; label: string; placeholder: string }> = [
  { key: "examples", label: "EXAMPLES — хорошие и плохие примеры", placeholder: "ХОРОШО: ...\nПЛОХО: ..." },
  { key: "inScope", label: "IN_SCOPE — что включить", placeholder: "Какие части задачи обязательно выполнить..." },
  { key: "outOfScope", label: "OUT_OF_SCOPE — что исключить", placeholder: "Что не делать и какие темы не затрагивать..." },
  { key: "sources", label: "SOURCES — источники и документы", placeholder: "Ссылки, названия документов, выдержки..." },
  { key: "terminology", label: "TERMINOLOGY — термины и определения", placeholder: "Термины, которые нужно использовать строго..." },
  { key: "acceptanceCriteria", label: "ACCEPTANCE_CRITERIA — критерии приёмки", placeholder: "Как проверить, что задача выполнена..." },
  { key: "risks", label: "RISKS — известные риски", placeholder: "Ошибки, ограничения, чувствительные места..." },
  { key: "budget", label: "BUDGET — лимиты", placeholder: "Лимит времени, объёма или токенов..." },
  { key: "tools", label: "TOOLS — доступные инструменты", placeholder: "Браузер, IDE, файлы, API, таблицы..." },
  { key: "stakeholders", label: "STAKEHOLDERS — участники", placeholder: "Кто принимает и кто использует результат..." },
  { key: "decisionsAlreadyMade", label: "DECISIONS_ALREADY_MADE — принятые решения", placeholder: "Что уже решено и не подлежит пересмотру..." },
  { key: "forbiddenTopics", label: "FORBIDDEN_TOPICS — запрещённые темы", placeholder: "Темы, слова или подходы, которых нужно избегать..." },
  { key: "securityLevel", label: "SECURITY_LEVEL — конфиденциальность", placeholder: "Например: публичные данные, внутреннее, строго конфиденциальное..." },
  { key: "localization", label: "LOCALIZATION — страна и локаль", placeholder: "Страна, юрисдикция, формат дат, валюты и единиц..." },
  { key: "outputConsumer", label: "OUTPUT_CONSUMER — потребитель результата", placeholder: "Человек, скрипт, API, система..." },
  { key: "versioning", label: "VERSIONING — версия и изменения", placeholder: "Например: v1.0, дата, формат патчей..." },
];

export const UniversalPromptCompiler: React.FC = () => {
  const [form, setForm] = useState<UPCForm>(EMPTY_UPC_FORM);
  const [hydrated, setHydrated] = useState(false);
  const [persistDraft, setPersistDraft] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");

  useEffect(() => {
    try {
      const persistent = window.localStorage.getItem(PERSIST_KEY) === "true";
      setPersistDraft(persistent);
      const stored = persistent
        ? window.localStorage.getItem(STORAGE_KEY)
        : window.sessionStorage.getItem(SESSION_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<UPCForm>;
        setForm({ ...EMPTY_UPC_FORM, ...parsed });
      }
    } catch {
      // A corrupt or unavailable browser draft must not prevent the compiler from opening.
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      if (persistDraft) {
        window.localStorage.setItem(PERSIST_KEY, "true");
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(form));
        window.sessionStorage.removeItem(SESSION_KEY);
      } else {
        window.localStorage.setItem(PERSIST_KEY, "false");
        window.localStorage.removeItem(STORAGE_KEY);
        window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(form));
      }
    } catch {
      // The current session remains usable if browser storage is unavailable.
    }
  }, [form, hydrated, persistDraft]);

  const compilation = useMemo(() => compileUniversalPrompt(form), [form]);

  const updateField = (key: keyof UPCForm, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setCopied(false);
    setCopyError("");
  };

  const handleCopy = async () => {
    if (!form.task.trim()) {
      setCopyError("Сначала заполните TASK — без описания задачи промпт не формируется.");
      return;
    }
    try {
      await navigator.clipboard.writeText(compilation.promptForExecutor);
      setCopied(true);
      setCopyError("");
    } catch {
      setCopied(false);
      setCopyError("Автоматическое копирование недоступно. Выделите текст в поле PROMPT_FOR_EXECUTOR и скопируйте его вручную.");
    }
  };

  const handleClear = () => {
    setForm(EMPTY_UPC_FORM);
    setCopied(false);
    setCopyError("");
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-indigo-500/30 bg-gradient-to-r from-indigo-950/70 via-slate-900 to-violet-950/60 p-6 shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-3 py-1 text-[11px] font-semibold tracking-wide text-indigo-200">
              <Sparkles className="h-3.5 w-3.5" />
              UNIVERSAL PROMPT COMPILER · UPC v1.0
            </div>
            <h2 className="text-xl font-bold text-white">Компилятор исполнительных промптов</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              Опишите задачу один раз. Компилятор соберёт структурированный промпт с границами, критериями приёмки, источниками правды, картой рисков и проверкой результата.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Очистить
            </button>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-3 text-[11px]">
          <span className="rounded-full border border-slate-700 bg-slate-950/60 px-3 py-1 text-slate-300">Домен: {compilation.domain}</span>
          <span className="rounded-full border border-slate-700 bg-slate-950/60 px-3 py-1 text-slate-300">Стратегия: {compilation.strategy}</span>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-700 bg-slate-950/60 px-3 py-1 text-slate-300">
            <input
              type="checkbox"
              checked={persistDraft}
              onChange={(event) => setPersistDraft(event.target.checked)}
              className="accent-indigo-500"
            />
            Сохранять черновик после закрытия браузера
          </label>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 grid grid-cols-1 gap-4 border-b border-slate-800 pb-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-2 block text-xs font-semibold text-slate-300">Домен задачи</span>
            <select
              value={form.domainOverride}
              onChange={(event) => {
                setForm((current) => ({ ...current, domainOverride: event.target.value as UPCDomain | "" }));
                setCopied(false);
              }}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-200 outline-none focus:border-indigo-500"
            >
              <option value="">Автоматически определить</option>
              {domainOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-2 block text-xs font-semibold text-slate-300">Стратегия компиляции</span>
            <select
              value={form.strategyOverride}
              onChange={(event) => {
                setForm((current) => ({ ...current, strategyOverride: event.target.value as UPCStrategy | "" }));
                setCopied(false);
              }}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-200 outline-none focus:border-indigo-500"
            >
              <option value="">Автоматически выбрать</option>
              {strategyOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-bold text-white">Основные параметры задачи</h3>
            <p className="mt-1 text-[11px] text-slate-500">Достаточно заполнить TASK. Остальные поля уточняют результат.</p>
          </div>
          <span className="text-[10px] text-slate-500">Поля можно оставить пустыми</span>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {mainFields.map((field) => (
            <label key={field.key} className={field.key === "task" || field.key === "context" ? "lg:col-span-2 block" : "block"}>
              <span className="mb-2 block text-xs font-semibold text-slate-300">{field.label}{field.key === "task" ? " *" : ""}</span>
              <textarea
                rows={field.rows}
                value={form[field.key]}
                onChange={(event) => updateField(field.key, event.target.value)}
                placeholder={field.placeholder}
                className="w-full resize-y rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs leading-relaxed text-slate-200 outline-none transition focus:border-indigo-500"
              />
            </label>
          ))}
        </div>

        <div className="mt-5 border-t border-slate-800 pt-4">
          <button
            type="button"
            onClick={() => setAdvancedOpen((value) => !value)}
            className="flex w-full items-center justify-between gap-3 text-left text-sm font-semibold text-indigo-300 hover:text-indigo-200"
            aria-expanded={advancedOpen}
          >
            <span>Дополнительные параметры (необязательно)</span>
            {advancedOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {advancedOpen && (
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              {advancedFields.map((field) => (
                <label key={field.key} className="block">
                  <span className="mb-2 block text-xs font-semibold text-slate-300">{field.label}</span>
                  <textarea
                    rows={3}
                    value={form[field.key]}
                    onChange={(event) => updateField(field.key, event.target.value)}
                    placeholder={field.placeholder}
                    className="w-full resize-y rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs leading-relaxed text-slate-200 outline-none transition focus:border-indigo-500"
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-sm font-bold text-white">Результат компиляции</h3>
            <p className="mt-1 text-[11px] text-slate-500">Исполнительный промпт можно использовать в любой совместимой LLM.</p>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            disabled={!form.task.trim()}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copied ? <Check className="h-4 w-4" /> : <Clipboard className="h-4 w-4" />}
            {copied ? "Промпт скопирован" : "Скопировать PROMPT_FOR_EXECUTOR"}
          </button>
        </div>

        {!form.task.trim() ? (
          <div className="mt-4 rounded-xl border border-amber-800/50 bg-amber-950/20 p-4 text-xs text-amber-200">
            Чтобы сформировать исполнительный промпт, заполните поле TASK. Остальные параметры можно оставить пустыми.
          </div>
        ) : (
          <>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Purpose</div>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">{compilation.purpose}</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Questions / Defaults</div>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">{compilation.questions.join(" ")}</p>
              </div>
            </div>
            {compilation.assumptions.length > 0 && (
              <div className="mt-3 rounded-xl border border-amber-900/40 bg-amber-950/10 p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">Assumption Ledger</div>
                <ul className="mt-2 list-inside list-disc space-y-1 text-[11px] leading-relaxed text-slate-400">
                  {compilation.assumptions.map((item, index) => <li key={index}>{item}</li>)}
                </ul>
              </div>
            )}
            <label className="mt-4 block">
              <span className="mb-2 block text-xs font-semibold text-slate-300">PROMPT_FOR_EXECUTOR — финальная версия</span>
              <textarea
                readOnly
                rows={28}
                value={compilation.promptForExecutor}
                onFocus={(event) => event.currentTarget.select()}
                className="w-full resize-y rounded-xl border border-slate-700 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-200 outline-none focus:border-indigo-500"
              />
            </label>
            {copyError && <p className="mt-3 text-xs text-amber-300">{copyError}</p>}
          </>
        )}
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">QUALITY_CHECKLIST</h3>
          <ul className="mt-3 space-y-2 text-[11px] leading-relaxed text-slate-400">
            {compilation.qualityChecklist.map((item, index) => <li key={index} className="flex gap-2"><span className="text-indigo-400">{index + 1}.</span><span>{item}</span></li>)}
          </ul>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">FEEDBACK_TEMPLATE</h3>
          <ol className="mt-3 list-inside list-decimal space-y-2 text-[11px] leading-relaxed text-slate-400">
            {compilation.feedbackTemplate.map((item, index) => <li key={index}>{item}</li>)}
          </ol>
          <div className="mt-4 border-t border-slate-800 pt-3">
            <h4 className="text-[11px] font-semibold text-slate-300">QUICK_START</h4>
            <ol className="mt-2 list-inside list-decimal space-y-1 text-[11px] text-slate-400">
              {compilation.quickStart.map((item, index) => <li key={index}>{item}</li>)}
            </ol>
          </div>
        </div>
      </section>
    </div>
  );
};
