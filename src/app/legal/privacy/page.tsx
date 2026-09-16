export const metadata = { title: 'Privacy Policy · Ozzie' };

export default function Privacy() {
  return (
    <main className="lg-doc">
      <h1>Privacy Policy</h1>
      <p className="lg-eff">Last updated: June 2, 2026</p>

      <p>This Privacy Policy explains how Astra AI (&ldquo;we,&rdquo; &ldquo;us&rdquo;) collects, uses, and protects information in connection with the Osiris platform and the Ozzie analyst (the &ldquo;Service&rdquo;). By using the Service, you agree to this Policy.</p>

      <h2>1. Information we collect</h2>
      <ul>
        <li><strong>Account &amp; billing.</strong> When you subscribe, our payment processor (Stripe) collects your email and payment details. We receive a customer identifier and subscription status from Stripe — we do not store your full card number.</li>
        <li><strong>Queries you submit.</strong> The targets you investigate (domains, IPs, organizations, people, wallets) and your chat messages are processed to produce results and may be logged for reliability, abuse prevention, and improving the Service.</li>
        <li><strong>Usage &amp; device data.</strong> Standard logs such as IP address, timestamps, and basic request metadata.</li>
        <li><strong>Session cookies.</strong> We use a signed, HttpOnly session cookie to maintain your login and entitlement state. We do not use third-party advertising trackers.</li>
      </ul>

      <h2>2. How we use information</h2>
      <ul>
        <li>To provide, operate, and secure the Service and produce intelligence results.</li>
        <li>To process subscriptions and prevent fraud and abuse.</li>
        <li>To maintain and improve reliability and quality.</li>
        <li>To comply with legal obligations and enforce our Terms and Acceptable Use Policy.</li>
      </ul>

      <h2>3. Data from public and third-party sources</h2>
      <p>The Service retrieves information about the targets you query from public records and third-party OSINT providers. That information originates from those sources, not from us. If you believe information surfaced about you is inaccurate or should not be processed, contact us at the address below and we will review the request consistent with applicable law and our source agreements.</p>

      <h2>4. The MIND connection</h2>
      <div className="lg-callout">When you connect your MIND account, we receive a <strong>scoped API key</strong> for your MIND knowledge graph via the &ldquo;Sign in with MIND&rdquo; flow. We store that key <strong>encrypted at rest</strong> and use it only to read context for, and write dossiers into, <em>your</em> graph at your direction. We never share it. You can disconnect at any time from the console, which deletes the stored key and revokes access. Your MIND data is governed by MIND&rsquo;s own privacy policy.</div>

      <h2>5. How we share information</h2>
      <p>We do <strong>not</strong> sell your personal information. We share data only with service providers that help us operate — notably <strong>Stripe</strong> (payments) and our infrastructure/hosting and model providers used to process requests — under appropriate confidentiality obligations, and where required by law or to protect the Service and users.</p>

      <h2>6. Data retention</h2>
      <p>We retain account and billing records for as long as your account is active and as required for legal, tax, and audit purposes. Query logs are retained for a limited period for reliability and abuse prevention, then deleted or aggregated. Connected MIND keys are retained only until you disconnect.</p>

      <h2>7. Security</h2>
      <p>We use industry-standard safeguards, including TLS in transit and encryption at rest for sensitive credentials such as connected MIND keys. No method of transmission or storage is perfectly secure; we cannot guarantee absolute security.</p>

      <h2>8. Your rights</h2>
      <p>Depending on where you live, you may have rights to access, correct, delete, or restrict processing of your personal information, and to data portability (for example under the EU/UK GDPR or the California CCPA/CPRA). To exercise these rights, contact us at the address below. We will not discriminate against you for exercising them.</p>

      <h2>9. Children</h2>
      <p>The Service is not directed to anyone under 18, and we do not knowingly collect personal information from children.</p>

      <h2>10. International transfers</h2>
      <p>We operate in the United States and may process information there and in other countries. Where required, we rely on appropriate safeguards for cross-border transfers.</p>

      <h2>11. Changes</h2>
      <p>We may update this Policy; we will revise the date above and, for material changes, provide notice where appropriate.</p>

      <h2>12. Contact</h2>
      <p>Privacy questions or requests: <a href="mailto:anthony@theastraway.com">anthony@theastraway.com</a>.</p>
    </main>
  );
}
