import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { StepConfirm } from "@/hooks/use-film";

/** "Make 2 videos? About 60 credits…": asked before an expensive step starts (with what the check found, if anything) */
export function StepConfirmDialog({ confirm, onClose }: { confirm: StepConfirm | null; onClose: () => void }) {
  return (
    <AlertDialog open={!!confirm} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirm?.text}</AlertDialogDescription>
        </AlertDialogHeader>
        {!!confirm?.list?.length && (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {confirm.list.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {confirm?.other && (
            <AlertDialogAction
              variant="outline"
              onClick={() => {
                confirm.other?.go();
                onClose();
              }}
            >
              {confirm.other.label}
            </AlertDialogAction>
          )}
          <AlertDialogAction
            onClick={() => {
              confirm?.go();
              onClose();
            }}
          >
            {confirm?.action ?? "Make them"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
