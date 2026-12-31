import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { jsPDF } from "jspdf";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";

window.PDFTools = {
  pdfjsLib,
  jsPDF
};
