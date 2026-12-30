'use strict';

// The "Report a problem" window. The main process prepares the text (runtime/problemReport.js); this shows all of it
// before anything is sent and keeps what the person wrote until the report has arrived.
function installProblemReport({ document, ipc, openModal, closeModal, toast }) {
    const byId = id => document.getElementById(id);
    const message = byId('problemReportMessage');
    const contact = byId('problemReportContact');
    const attach = byId('problemReportLogs');
    const preview = byId('problemReportPreview');
    const status = byId('problemReportStatus');
    const send = byId('problemReportSend');
    let draft = null;
    let sending = false;

    function render() {
        preview.textContent = draft ? [draft.details, attach.checked ? draft.logs : ''].filter(Boolean).join('\n\n') : '';
        send.disabled = sending || !draft || !message.value.trim();
        send.textContent = sending ? 'Sending…' : 'Send report';
        message.readOnly = contact.readOnly = sending;
        attach.disabled = sending;
    }

    function say(text, isError = false) {
        status.textContent = text;
        status.classList.toggle('is-error', isError);
    }

    async function open() {
        openModal('problemReportModal');
        if (sending) return;
        say('');
        draft = null;
        render();
        try { draft = await ipc.invoke('problem-report-prepare'); }
        catch (_) { say('Sail could not put the report together.', true); }
        render();
    }

    async function submit() {
        if (sending || !draft || !message.value.trim()) return;
        sending = true;
        say('');
        render();
        let result;
        try {
            result = await ipc.invoke('problem-report-send', {
                id: draft.id, message: message.value, contact: contact.value, includeLogs: attach.checked
            });
        } catch (_) { result = null; }
        sending = false;
        if (result && result.ok) {
            draft = null;
            message.value = '';
            closeModal('problemReportModal');
            toast('Report sent. Thank you!', { tone: 'success' });
        } else {
            say(result && result.error || 'The report could not be delivered. Your text is still here, so you can try again.', true);
        }
        render();
    }

    byId('openProblemReportBtn').addEventListener('click', open);
    message.addEventListener('input', render);
    attach.addEventListener('change', render);
    send.addEventListener('click', submit);
    render();
    return { open };
}

module.exports = { installProblemReport };
