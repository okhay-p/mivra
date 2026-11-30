import { Download } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { downloadVaultExport } from "./api.js";

const ABOUT = "Concepts and memories as linked notes, for your Obsidian vault. Your own notes aren't included.";

/**
 * Downloads what Mivra knows as an Obsidian vault folder (ADR-014): concepts and memories as linked notes, to unzip
 * into the learner's own vault. Their notes aren't in it, and importing the vault again skips these files.
 * In the Memory screen's header (`header`), it's a compact button with its feedback inline beneath it (issue #164).
 */
export function ExportVault({ variant = "panel" }: { variant?: "panel" | "header" }) {
  const [state, setState] = useState<{ step: "idle" | "busy" } | { step: "done"; filename: string } | { step: "error"; error: string }>({ step: "idle" });
  const run = async () => {
    setState({ step: "busy" });
    const result = await downloadVaultExport();
    setState(result.ok ? { step: "done", filename: result.filename } : { step: "error", error: result.error });
  };
  const header = variant === "header";
  const note = header ? "text-[0.75rem] max-w-[18rem] sm:text-right" : "text-sm";
  return (
    <div className={cn("flex flex-col gap-1.5", header && "items-start sm:items-end")}>
      <Button
        type="button"
        variant="outline"
        size={header ? "sm" : "default"}
        className={cn(!header && "self-start")}
        disabled={state.step === "busy"}
        onClick={() => void run()}
        title={header ? ABOUT : undefined}
      >
        {state.step === "busy" ? <Spinner aria-hidden="true" /> : <Download aria-hidden="true" />}
        Export to Obsidian
      </Button>
      <p className={cn("text-muted-foreground", note, header && state.step !== "done" && "sr-only")} role="status">
        {state.step === "done" ? `Downloaded ${state.filename}. Unzip it into your vault: it adds a Mivra folder of concepts and memories that link to your notes.` : header ? "" : ABOUT}
      </p>
      {state.step === "error" && (
        <p className={cn("text-destructive", note)} role="alert">
          {state.error}
        </p>
      )}
    </div>
  );
}
