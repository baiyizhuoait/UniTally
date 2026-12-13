import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { installLocalProfile } from "@/lib/aiConfig";

if (import.meta.env.DEV && ['localhost', '127.0.0.1'].includes(location.hostname)) {
  installLocalProfile('demo', import.meta.env.VITE_OLLAMA_URL, import.meta.env.VITE_OLLAMA_MODEL);
}

createRoot(document.getElementById("root")!).render(<App />);
