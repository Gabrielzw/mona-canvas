import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Upload } from "lucide-react";
import { TRANSITION_PANEL } from "@/lib/motion";

export function DropOverlay({ visible, importing = false }: { visible: boolean; importing?: boolean }) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={TRANSITION_PANEL}
          className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-3xl border-2 border-dashed border-primary/50 bg-background/60 backdrop-blur-sm"
        >
          <div className="surface-glass flex flex-col items-center gap-2 rounded-2xl px-8 py-6 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
              {importing ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            </div>
            <div className="font-display text-sm font-semibold text-foreground">
              {importing ? "正在导入素材..." : "释放文件以导入到画布"}
            </div>
            <div className="font-mono text-[11px] text-muted-foreground">
              {importing ? "正在导入本地素材" : "支持图片、音频（MP3/WAV/M4A/AAC）与视频（MP4/MOV/WEBM 等）"}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
