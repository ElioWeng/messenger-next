import type { Metadata } from "next";
import "./globals.css";
import GlobalCallListener from "@/components/GlobalCallListener";

export const metadata: Metadata = {
  title: "MESSENGER NEXT",
  description: "MESSENGER NEXT 本地核心通讯 MVP（Phase 1B）— 传输加密，端到端加密建设中",
};

/* 防闪烁脚本：默认浅色；仅当 localStorage mn-theme 明确存为 dark 时用深色。
   （Phase 1B：浅色默认，不再跟随系统深色偏好。） */
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('mn-theme');if(t==='dark'){document.documentElement.classList.add('dark')}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" className="h-full" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="h-full bg-bg text-text1 antialiased">
        {children}
        {/* N1：应用级来电监听（全站只一份；未登录时内部不建 WS、不弹窗） */}
        <GlobalCallListener />
      </body>
    </html>
  );
}
