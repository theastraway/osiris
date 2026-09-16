import Link from 'next/link';
import './legal.css';

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="lg-wrap">
      <div className="lg-bar">
        <a className="lg-brand" href="/"><img src="/ozzie-logo.jpg" alt="" /><span><b>OZZIE</b><span>OSINT · MIND</span></span></a>
        <nav className="lg-nav">
          <Link href="/legal/terms">Terms of Use</Link>
          <Link href="/legal/privacy">Privacy</Link>
          <Link href="/legal/acceptable-use">Acceptable Use</Link>
        </nav>
      </div>
      {children}
      <div className="lg-foot">
        Ozzie is an autonomous OSINT analyst by Astra AI. · <a href="/">Back to Osiris</a> · <a href="/ozzie">Open the console</a><br />
        Questions: <a href="mailto:anthony@theastraway.com">anthony@theastraway.com</a>
      </div>
    </div>
  );
}
