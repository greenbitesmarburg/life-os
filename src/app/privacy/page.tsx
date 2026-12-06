import Link from 'next/link';

export const metadata = { title: 'Privacy · Life OS' };

/**
 * Template privacy notice describing how this software processes data.
 * The operator (you) must add their own name/contact as controller before offering it to others.
 */
export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-10 text-sm leading-relaxed">
      <Link href="/" className="text-primary hover:underline">← Back</Link>
      <h1 className="mt-4 text-2xl font-semibold">Privacy notice</h1>
      <p className="mt-2 text-muted-foreground">How Life OS handles your data. If you run Life OS for other people, add your name and contact details as the data controller here.</p>

      <h2 className="mt-8 text-base font-semibold">What is stored</h2>
      <p className="mt-2">Your account e-mail, the records you create (tasks, appointments, contracts, transactions, budgets, inbox notes) and documents you upload. Data is stored in the Supabase project configured by the operator; every table is protected by row-level security so only members of a workspace can read it.</p>

      <h2 className="mt-6 text-base font-semibold">Documents</h2>
      <p className="mt-2">Files are kept unchanged in a private storage bucket. They are only accessible through short-lived signed links created for you. Text recognition (OCR) runs in your browser — files are not sent to an OCR service.</p>

      <h2 className="mt-6 text-base font-semibold">AI assistant (optional)</h2>
      <p className="mt-2">The AI assistant is off until you give consent in Settings. When you choose to analyse an item with AI, only its recognised text is sent from the server to the configured AI provider (Google Gemini, Groq, OpenRouter, or a self-hosted Ollama server — tried in that order if one is unavailable). Original files are never sent. If you separately allow the assistant to answer from your records, a compact summary of the relevant records (titles, dates, amounts, names of payees) is sent with your question. On free tiers, cloud providers may use submitted content to improve their products, so avoid using the AI for highly sensitive information. AI responses are cached on our database for up to 30 days, only for you, to save quota; usage counts are kept per day. You can withdraw consent at any time; afterwards nothing is sent. Voice input in the assistant uses your browser’s built-in speech recognition: in Chrome and Edge the audio is processed by the browser vendor (e.g. Google); only the recognised text reaches Life OS.</p>
      <h2 className="mt-6 text-base font-semibold">Document search and explanations</h2>
      <p className="mt-2">Recognised document text is split into passages and indexed in your own database so you can search inside documents; this keyword search never uses AI. <strong>Smart search</strong> is a separate opt-in in Settings: the passages of all documents in workspaces you can edit are sent to the configured embedding provider (Google Gemini or a self-hosted Ollama server) to compute number vectors that are stored in your database. Switching it off deletes those vectors. When you ask a question about your documents with AI switched on, only the few most relevant passages are sent with your question — not whole documents. Plain-language explanations and version comparisons use AI only when you switch it on for that action; otherwise built-in rules are used. Explanations are not legal advice.</p>
      <h2 className="mt-6 text-base font-semibold">Automations and webhooks</h2>
      <p className="mt-2">Automations run only the rules you create, in your workspaces, once a day and when you press “Run now”. They can create notifications and tasks for members of the workspace and prepare letter drafts; letters are never sent automatically. If you add a webhook action, the event that triggered it (title, date, amount, payee or partner name and a link into Life OS — no document contents) is sent to the address you entered, for example your own n8n server; that service then processes it under its own terms. Incoming webhooks are protected by a secret address of which only a hash is stored. A run log of what each rule did is kept until you delete the rule; you can export it with your data.</p>

      <h2 className="mt-6 text-base font-semibold">Google and Microsoft accounts</h2>
      <p className="mt-2">If you connect a Google or Microsoft account in Settings, Life OS asks only for the permissions of the features you choose: your calendar (read and write) and, if you want, read-only access to your mail. The access tokens are stored encrypted and are used only by the server to sync. Calendar appointments are copied into the workspace you choose, and changes you make in Life OS are sent back if you turn that on. From your mail, only PDF and image attachments are imported into Documents, together with the sender, subject and date in an import log; message texts are not stored and mails are never changed, sent or deleted. Data received from Google APIs is used only to provide these features to you and is not used for advertising or shared with others. You can disconnect at any time; this deletes the stored access (and revokes it at Google). Imported documents and appointments stay until you delete them.</p>

      <h2 className="mt-6 text-base font-semibold">Shared workspaces</h2>
      <p className="mt-2">You can share a business or custom workspace by creating an invitation link for a specific e-mail address; your personal workspace is never shared. The link is sent by you, not by Life OS, and only a fingerprint of it is stored. Members of a shared workspace can see each other’s display name and e-mail address and, within the areas the owner allows, the workspace’s records and files, including the activity log of who changed what. The owner can change or remove a member’s access at any time, and members can leave. Your personal workspace and connected Google or Microsoft accounts stay private.</p>

      <h2 className="mt-6 text-base font-semibold">Installed app, offline captures and reviews</h2>
      <p className="mt-2">If you install Life OS or open it often, your browser keeps the app’s program files, icons and an offline page so it starts faster; your records are never stored there. Notes and photos you capture while offline are kept only on that device (in the browser’s storage) until they are sent to your inbox, and you can delete them on the offline page before that. Your morning and evening reviews (priorities, mood, energy and notes) are visible only to you, also in shared workspaces.</p>

      <h2 className="mt-6 text-base font-semibold">Backups and two-step sign-in</h2>
      <p className="mt-2">If you turn on backups, a compressed copy of your data export is stored in a private folder of the app’s storage that only you can access; older copies beyond the number you choose are deleted automatically, and all of them are deleted with your account. Original files are not copied. If you turn on two-step sign-in, your authenticator is registered with our authentication provider (Supabase); the shared secret is used only to check your codes.</p>

      <h2 className="mt-6 text-base font-semibold">Notifications and e-mail</h2>
      <p className="mt-2">Reminders are generated from your own data. E-mail digests are only sent if you enable them and the operator has connected an n8n webhook, which then receives the digest text and your e-mail address.</p>

      <h2 className="mt-6 text-base font-semibold">Your rights</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><strong>Access & portability:</strong> Settings → Privacy & data → Export my data downloads everything as JSON.</li>
        <li><strong>Rectification:</strong> edit any record directly in the app.</li>
        <li><strong>Erasure:</strong> Settings → Privacy & data → Delete account removes your account, all records and all stored files immediately.</li>
        <li><strong>Withdraw consent:</strong> AI consent can be withdrawn in Settings at any time.</li>
      </ul>

      <h2 className="mt-6 text-base font-semibold">Cookies</h2>
      <p className="mt-2">Only technically necessary cookies are used to keep you signed in. There is no tracking or analytics. Your theme and selected workspace are remembered in your browser’s local storage.</p>
    </main>
  );
}
