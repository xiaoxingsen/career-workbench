export type ElectronDeliveryMode = 'dry_run' | 'semi_auto' | 'auto';

export type ElectronDeliveryOutcome =
  | 'dry_run_ok'
  | 'awaiting_confirm'
  | 'sent'
  | 'skipped'
  | 'paused_challenge'
  | 'failed';

export type DeliveryFaultScope = 'queue' | 'platform' | 'task';
export type DeliveryActionKind = 'greeted' | 'platform_resume' | 'attachment_sent';

export interface ElectronDeliveryRequest {
  platform: string;
  url: string;
  mode: ElectronDeliveryMode;
  greeting?: string;
  greetingPolicy?: 'custom_message' | 'app_preset' | 'manual_only';
  repeatChat?: boolean;
}

export interface ElectronDeliveryResult {
  outcome: ElectronDeliveryOutcome;
  deliveryAction?: DeliveryActionKind;
  message: string;
  faultCode?: string;
  faultScope: DeliveryFaultScope;
}

export function classifyDeliveryFault(
  outcome: ElectronDeliveryOutcome,
  faultCode?: string,
): DeliveryFaultScope {
  if (outcome === 'paused_challenge' || faultCode === 'challenge') {
    return 'queue';
  }
  if (faultCode === 'login_required' || faultCode === 'daily_limit') {
    return 'platform';
  }
  return 'task';
}

export function buildBossDeliveryScript(req: {
  mode: ElectronDeliveryMode;
  greeting?: string;
  repeatChat?: boolean;
}): string {
  const mode = JSON.stringify(req.mode);
  const greeting = JSON.stringify((req.greeting ?? '').trim());
  const repeatChat = Boolean(req.repeatChat);

  return `(async () => {
    const mode = ${mode};
    const greeting = ${greeting};
    const repeatChat = ${repeatChat};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const bodyText = (document.body?.innerText || '').slice(0, 6000);

    if (/滑动验证|请完成验证|访问过于频繁|账号异常|安全验证|行为异常|人机验证/.test(bodyText) || /captcha|verify|security-check/i.test(location.href)) {
      return { outcome: 'paused_challenge', faultCode: 'challenge', message: '检测到 BOSS直聘安全验证，已暂停队列交由人工处理' };
    }
    if (/login|web\\/user/i.test(location.href) || document.querySelector('.login-dialog-wrapper, .wx-login-box')) {
      return { outcome: 'failed', faultCode: 'login_required', message: 'BOSS直聘尚未登录或登录态已过期，请先在浏览窗扫码登录' };
    }

    const candidates = Array.from(document.querySelectorAll('.btn-startchat, a.btn-startchat, .op-btn-chat, button, a'));
    const chatBtn = candidates.find((el) => {
      const txt = clean(el.innerText);
      return txt === '立即沟通' || txt === '继续沟通' || /^立即沟通/.test(txt) || /^继续沟通/.test(txt);
    });
    if (!chatBtn) {
      return { outcome: 'failed', faultCode: 'button_missing', message: '未找到「立即沟通」按钮（岗位可能已下线或页面未加载完成）' };
    }

    const btnText = clean(chatBtn.innerText);
    if (/继续沟通/.test(btnText) && !repeatChat) {
      return { outcome: 'skipped', faultCode: 'already_applied', message: '该岗位已沟通过（按钮为「继续沟通」），按设置自动跳过' };
    }

    if (mode === 'dry_run') {
      chatBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return { outcome: 'dry_run_ok', message: '演练通过：已识别「' + btnText + '」按钮，未执行发送' };
    }

    if (mode === 'auto' && !greeting) {
      return { outcome: 'failed', faultCode: 'greeting_missing', message: 'BOSS直聘受控实投需要有效的打招呼语' };
    }

    chatBtn.click();
    let inputEl = null;
    for (let i = 0; i < 8; i++) {
      await sleep(350);
      inputEl = document.querySelector('.chat-input, #chat-input, textarea[placeholder*="聊"], div[contenteditable="true"].input-area, div[contenteditable="true"]');
      if (inputEl) break;
    }

    if (!inputEl) {
      if (mode === 'semi_auto') {
        return { outcome: 'awaiting_confirm', message: '已触发沟通入口，请在浏览窗确认沟通窗口并手动发送' };
      }
      const afterText = clean(chatBtn.innerText);
      if (/继续沟通/.test(afterText)) {
        return { outcome: 'sent', deliveryAction: 'greeted', message: '已发起 BOSS 沟通（状态变为「继续沟通」，记为已打招呼，未记为已发附件或简历）' };
      }
      return { outcome: 'awaiting_confirm', message: '已打开沟通流程但未检测到文本输入框，请在浏览窗核对是否已发出' };
    }

    if (greeting) {
      inputEl.focus();
      if ('value' in inputEl) {
        inputEl.value = greeting;
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        inputEl.textContent = greeting;
        inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, data: greeting, inputType: 'insertText' }));
      }
    }

    if (mode === 'semi_auto') {
      return { outcome: 'awaiting_confirm', message: '已打开沟通窗并预填招呼语，请在浏览窗核对后手动点击发送' };
    }

    await sleep(450);
    const sendBtn = Array.from(document.querySelectorAll('.btn-send, button.btn-send, button, a')).find((el) => {
      const txt = clean(el.innerText);
      return txt === '发送' || el.classList.contains('btn-send');
    });
    if (!sendBtn) {
      return { outcome: 'awaiting_confirm', message: '已填入招呼语但未找到发送按钮，请在浏览窗手动点击发送' };
    }

    sendBtn.click();
    await sleep(1200);
    const snippet = greeting.slice(0, 12);
    const chatBubbles = Array.from(document.querySelectorAll('.chat-record .text, .message-item, .im-chat-record, .chat-message')).map((el) => clean(el.innerText));
    const verifiedBubble = snippet && chatBubbles.some((t) => t.includes(snippet));
    if (verifiedBubble) {
      return { outcome: 'sent', deliveryAction: 'greeted', message: '已发送打招呼语并在聊天区确认消息气泡（记为已打招呼，未关联定稿附件）' };
    }
    return { outcome: 'awaiting_confirm', message: '已点击发送，但未能确认文字气泡（受控面板可能校验真实输入），请在浏览窗确认后点「确认已打招呼」或「确认已发平台简历」' };
  })()`;
}

export function buildLiepinDeliveryScript(req: {
  mode: ElectronDeliveryMode;
  greetingPolicy?: 'custom_message' | 'app_preset' | 'manual_only';
  repeatChat?: boolean;
}): string {
  const mode = JSON.stringify(req.mode);
  const repeatChat = Boolean(req.repeatChat);

  return `(async () => {
    const mode = ${mode};
    const repeatChat = ${repeatChat};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const bodyText = (document.body?.innerText || '').slice(0, 6000);

    if (/滑动验证|请完成验证|访问过于频繁|账号异常|安全验证|行为异常|人机验证/.test(bodyText) || /captcha|verify/i.test(location.href)) {
      return { outcome: 'paused_challenge', faultCode: 'challenge', message: '检测到猎聘安全验证，已暂停队列交由人工处理' };
    }
    if (/login|passport/i.test(location.href) || document.querySelector('.login-dialog, [class*="passport-login"]')) {
      return { outcome: 'failed', faultCode: 'login_required', message: '猎聘尚未登录或登录态已过期，请先在浏览窗扫码登录' };
    }

    const candidates = Array.from(document.querySelectorAll('a.btn-main[data-selector="chat-chat"], [data-selector="chat-chat"], .job-apply-content button, .job-apply-content a, button, a'));
    const actionBtn = candidates.find((el) => {
      const txt = clean(el.innerText);
      return txt === '聊一聊' || txt === '继续聊' || txt === '立即投递' || txt === '已投递' || txt === '投递简历';
    });

    if (!actionBtn) {
      return { outcome: 'failed', faultCode: 'button_missing', message: '未找到猎聘「聊一聊 / 立即投递」按钮' };
    }

    const btnText = clean(actionBtn.innerText);
    if ((/继续聊|已投递/.test(btnText)) && !repeatChat) {
      return { outcome: 'skipped', faultCode: 'already_applied', message: '该猎聘岗位状态为「' + btnText + '」，已自动跳过' };
    }

    if (mode === 'dry_run') {
      actionBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return { outcome: 'dry_run_ok', message: '演练通过：已定位猎聘「' + btnText + '」入口，未执行发送' };
    }

    if (mode === 'semi_auto') {
      actionBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return { outcome: 'awaiting_confirm', message: '已打开猎聘岗位页，请在浏览窗点击「' + btnText + '」（将自动使用猎聘 App 预设招呼语）' };
    }

    actionBtn.click();
    await sleep(1600);
    const updatedText = clean(actionBtn.innerText);
    const imOpen = Boolean(document.querySelector('[class*="im-"], .chat-window, [data-selector="im-panel"]'));
    if (updatedText === '已投递' && /投递/.test(btnText)) {
      return { outcome: 'sent', deliveryAction: 'platform_resume', message: '已确认猎聘平台简历投递（按钮变为「已投递」，未自动关联本地定稿附件）' };
    }
    if (/继续聊/.test(updatedText) || imOpen) {
      return { outcome: 'sent', deliveryAction: 'greeted', message: '已触发猎聘「' + btnText + '」（仅进入聊天打招呼状态，未记为已发简历）' };
    }
    if (/已投递/.test(updatedText)) {
      return { outcome: 'awaiting_confirm', message: '猎聘按钮状态为「已投递」，请在浏览窗确认是否实际发出了简历或附件' };
    }
    return { outcome: 'awaiting_confirm', message: '已点击猎聘入口，请在浏览窗确认是仅打招呼还是已投递简历' };
  })()`;
}

export function buildGenericDeliveryScript(req: { mode: ElectronDeliveryMode }): string {
  const mode = JSON.stringify(req.mode);
  return `(() => {
    const mode = ${mode};
    const bodyText = (document.body?.innerText || '').slice(0, 6000);
    if (/滑动验证|请完成验证|访问过于频繁|账号异常|安全验证|行为异常|人机验证/.test(bodyText) || /captcha|verify/i.test(location.href)) {
      return { outcome: 'paused_challenge', faultCode: 'challenge', message: '检测到平台安全验证，已暂停交由人工处理' };
    }
    if (mode === 'dry_run') {
      return { outcome: 'dry_run_ok', message: '演练通过：已成功打开目标岗位页面，可切换半自动或人工完成投递' };
    }
    return { outcome: 'awaiting_confirm', message: '已在隔离浏览窗打开该岗位页面，请手动完成投递后点击「人工确认已投递」同步台账' };
  })()`;
}

export function buildDeliveryScript(req: ElectronDeliveryRequest): string {
  const plat = req.platform.trim().toLowerCase();
  if (plat === 'boss') {
    return buildBossDeliveryScript({
      mode: req.mode,
      greeting: req.greeting,
      repeatChat: req.repeatChat,
    });
  }
  if (plat === 'liepin') {
    return buildLiepinDeliveryScript({
      mode: req.mode,
      greetingPolicy: req.greetingPolicy,
      repeatChat: req.repeatChat,
    });
  }
  return buildGenericDeliveryScript({ mode: req.mode });
}
