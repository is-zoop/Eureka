import { Inter, JetBrains_Mono, Noto_Sans_SC } from "next/font/google";

const inter = Inter({ subsets: ["latin"], variable: "--font-ui-latin", display: "swap" });
const notoSansSC = Noto_Sans_SC({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-ui-sc", display: "swap" });
const jetBrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains-mono", display: "swap" });
export const fontVariableClasses = `${inter.variable} ${notoSansSC.variable} ${jetBrainsMono.variable}`;
