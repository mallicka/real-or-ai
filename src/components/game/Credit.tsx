import type { ReactNode } from "react";
import type { CreditDTO, Label } from "@/lib/api-types";

function Ext({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  );
}

/** Attribution line for a revealed image. Shared by results and the credits page. */
export function CreditLine({ label, credit, voided }: { label: Label; credit: CreditDTO | null; voided: boolean }) {
  if (!credit) return <span className="credit credit-removed">Removed</span>;
  if (label === "ai") {
    return (
      <span className="credit">
        {credit.generator_model ? <>Generated with {credit.generator_model}</> : "AI-generated for Real or AI"}
        {voided ? " · voided" : null}
      </span>
    );
  }
  return (
    <span className="credit">
      Photo
      {credit.author_name ? (
        <>
          {" "}
          by <Ext href={credit.author_url}>{credit.author_name}</Ext>
        </>
      ) : null}
      {credit.source ? (
        <>
          {" "}
          on <Ext href={credit.source_url}>{credit.source}</Ext>
        </>
      ) : null}
      {credit.license ? <> · {credit.license}</> : null}
      {voided ? " · voided" : null}
    </span>
  );
}
