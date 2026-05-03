// server.js
const express = require("express");
const axios = require("axios");

const app = express();
const PORT = process.env.PORT || 3000;

// ==========================
// API gốc mới
// ==========================
const API_URL = "https://wtxmd52.tele68.com/v1/txmd5/lite-sessions?cp=R&cl=R&pf=web&at=62385f65eb49fcb34c72a7d6489ad91d";

// ==========================
// Cache dữ liệu
// ==========================
let CACHE = {
  phien: "0",
  ket_qua: "đang tải",
  xuc_xac: "0-0-0",
  du_doan: "đang phân tích",
  do_tin_cay: "0%",
  cau_dang_chay: "-",
  loai_cau: "đang phân tích",
  ty_le_tai: "0%",
  ty_le_xiu: "0%",
  chi_tiet_cau: ""
};

// ==========================
// Hàm xác định Tài/Xỉu dựa trên tổng điểm
// ==========================
function getTaiXiu(total) {
  return total >= 11 ? "tài" : "xỉu";
}

// ==========================
// Hàm tạo chuỗi cầu từ dữ liệu (dùng để hiển thị)
// ==========================
function buildCau(data, len = 12) {
  return data
    .slice(0, len)
    .map((i) => (i.ket_qua === "tài" ? "t" : "x"))
    .join("");
}

// ==========================
// Hàm phân tích chuỗi liên tiếp (streak)
// ==========================
function getStreak(data) {
  if (!data.length) return { side: "tài", count: 1 };
  const first = data[0].ket_qua;
  let count = 1;
  for (let i = 1; i < data.length; i++) {
    if (data[i].ket_qua === first) count++;
    else break;
  }
  return { side: first, count };
}

// ==========================
// Hàm thống kê tần suất Tài/Xỉu
// ==========================
function analyzePattern(data, range = 20) {
  let tai = 0, xiu = 0;
  const sample = data.slice(0, range);
  sample.forEach(i => {
    if (i.ket_qua === "tài") tai++;
    else xiu++;
  });
  return { tai, xiu, total: sample.length };
}

// ==========================
// Hàm phát hiện các mẫu cầu nâng cao
// Trả về: { type, confidence, shouldBreak, breakDirection }
// ==========================
function detectPatterns(data) {
  if (data.length < 8) return { type: "không đủ dữ liệu", confidence: 0, shouldBreak: false };

  const arr = data.slice(0, 20).map(i => i.ket_qua === "tài" ? "t" : "x");
  const streak = getStreak(data);
  const stats10 = analyzePattern(data, 10);
  const stats20 = analyzePattern(data, 20);

  // --- Cầu bệt (chuỗi liên tiếp) ---
  if (streak.count >= 4) {
    let shouldBreak = streak.count >= 7;
    let conf = 70 + Math.min(streak.count, 6) * 2; // 78-82
    return {
      type: `cầu bệt ${streak.side}`,
      confidence: conf,
      shouldBreak,
      breakDirection: streak.side === "tài" ? "xỉu" : "tài"
    };
  }

  // --- Cầu 1-1 (luân phiên) ---
  let is1_1 = true;
  for (let i = 1; i < 8; i++) {
    if (arr[i] === arr[i - 1]) { is1_1 = false; break; }
  }
  if (is1_1) {
    return {
      type: "cầu 1-1",
      confidence: 85,
      shouldBreak: false,
      breakDirection: null
    };
  }

  // --- Cầu 2-2 (cặp đôi) ---
  let is2_2 = true;
  for (let i = 0; i < 8; i += 2) {
    if (arr[i] !== arr[i + 1]) { is2_2 = false; break; }
    if (i > 0 && arr[i] === arr[i - 2]) { is2_2 = false; break; }
  }
  if (is2_2) {
    // Tính xem đã chạy được bao nhiêu cặp
    const pairs = Math.floor(arr.length / 2);
    const shouldBreak = pairs >= 6; // sau 6 cặp (12 phiên) dễ gãy
    return {
      type: "cầu 2-2",
      confidence: 80,
      shouldBreak,
      breakDirection: arr[0] === "t" ? "xỉu" : "tài"
    };
  }

  // --- Cầu 1-2 (một tài, hai xỉu hoặc ngược lại) ---
  let is1_2 = true;
  let firstOfPattern = arr[0];
  for (let i = 0; i < 9; i += 3) {
    if (arr[i] !== firstOfPattern || arr[i + 1] !== (firstOfPattern === "t" ? "x" : "t") || arr[i + 2] !== (firstOfPattern === "t" ? "x" : "t")) {
      is1_2 = false;
      break;
    }
  }
  if (is1_2) {
    const cycles = Math.floor(arr.length / 3);
    const shouldBreak = cycles >= 5;
    return {
      type: "cầu 1-2",
      confidence: 75,
      shouldBreak,
      breakDirection: firstOfPattern === "t" ? "tài" : "xỉu" // ngược với xu hướng mẫu
    };
  }

  // --- Cầu 3-3 (ba tài, ba xỉu) ---
  let is3_3 = true;
  if (arr.length < 6) is3_3 = false;
  else {
    const firstBlock = arr[0];
    for (let i = 0; i < 3; i++) if (arr[i] !== firstBlock) { is3_3 = false; break; }
    for (let i = 3; i < 6; i++) if (arr[i] === firstBlock) { is3_3 = false; break; }
  }
  if (is3_3) {
    const blocks = Math.floor(arr.length / 3);
    const shouldBreak = blocks >= 4;
    return {
      type: "cầu 3-3",
      confidence: 85,
      shouldBreak,
      breakDirection: arr[0] === "t" ? "xỉu" : "tài"
    };
  }

  // --- Cầu nghiêng (thống kê mất cân bằng) ---
  const ratioTai10 = stats10.tai / stats10.total;
  const ratioXiu10 = stats10.xiu / stats10.total;
  if (ratioTai10 > 0.7 || ratioXiu10 > 0.7) {
    const dominant = ratioTai10 > 0.7 ? "tài" : "xỉu";
    return {
      type: `cầu nghiêng ${dominant} (mất cân bằng)`,
      confidence: 70,
      shouldBreak: true,
      breakDirection: dominant === "tài" ? "xỉu" : "tài"
    };
  }

  // --- Không phát hiện mẫu nào ---
  return { type: "không rõ ràng", confidence: 55, shouldBreak: false };
}

// ==========================
// Thuật toán dự đoán nâng cao – mạnh bẻ cầu
// ==========================
function predict(data) {
  if (!data.length) {
    return {
      du_doan: "tài",
      do_tin_cay: "50%",
      loai_cau: "không có dữ liệu",
      chi_tiet: "chưa có dữ liệu"
    };
  }

  const patterns = detectPatterns(data);
  let du_doan = "tài";
  let confidence = 60;
  let chi_tiet = "";

  // Mặc định lấy kết quả mới nhất
  const lastResult = data[0].ket_qua;

  // Xử lý theo loại cầu phát hiện
  switch (true) {
    case patterns.type.startsWith("cầu bệt"):
      if (patterns.shouldBreak) {
        du_doan = patterns.breakDirection;
        confidence = 90;
        chi_tiet = "Bệt dài -> bẻ cầu mạnh";
      } else {
        du_doan = lastResult; // theo cầu
        confidence = patterns.confidence;
        chi_tiet = "Theo bệt";
      }
      break;

    case patterns.type === "cầu 1-1":
      du_doan = lastResult === "tài" ? "xỉu" : "tài";
      confidence = 85;
      chi_tiet = "Cầu 1-1: đảo chiều";
      break;

    case patterns.type === "cầu 2-2":
      if (patterns.shouldBreak) {
        du_doan = patterns.breakDirection;
        confidence = 85;
        chi_tiet = "Cầu 2-2 dài -> bẻ";
      } else {
        // Dự đoán theo cặp hiện tại: nếu đang ở vị trí đầu của cặp thì giữ nguyên
        du_doan = lastResult; // theo nhịp
        confidence = 80;
        chi_tiet = "Cầu 2-2: tiếp tục nhịp";
      }
      break;

    case patterns.type === "cầu 1-2":
      if (patterns.shouldBreak) {
        du_doan = patterns.breakDirection;
        confidence = 80;
        chi_tiet = "Cầu 1-2 dài -> bẻ";
      } else {
        // Xác định vị trí trong mẫu
        const arr = data.slice(0, 3).map(i => i.ket_qua);
        // Nếu mới ra 1 tài, tiếp theo sẽ là 2 xỉu, nhưng ta dự đoán phiên tiếp theo là xỉu
        if (arr[0] === "tài" && arr[1] === "xỉu" && arr[2] === "xỉu") {
          // đã hết 1-2, bắt đầu lại: dự đoán tài
          du_doan = "tài";
        } else if (arr[0] === "xỉu" && arr[1] === "tài" && arr[2] === "tài") {
          du_doan = "xỉu";
        } else {
          // đang trong mẫu: nếu phiên trước là tài và mới 1 phiên, tiếp là xỉu
          du_doan = lastResult === "tài" ? "xỉu" : "tài";
        }
        confidence = 75;
        chi_tiet = "Cầu 1-2: theo mẫu";
      }
      break;

    case patterns.type === "cầu 3-3":
      if (patterns.shouldBreak) {
        du_doan = patterns.breakDirection;
        confidence = 90;
        chi_tiet = "Cầu 3-3 dài -> bẻ";
      } else {
        // Tiếp tục theo block hiện tại
        const blockFirst = data[0].ket_qua;
        const countInBlock = getStreak(data).count;
        if (countInBlock < 3) {
          du_doan = blockFirst; // cùng phía
        } else {
          du_doan = blockFirst === "tài" ? "xỉu" : "tài"; // chuyển block
        }
        confidence = 85;
        chi_tiet = "Cầu 3-3: theo nhịp block";
      }
      break;

    case patterns.type.startsWith("cầu nghiêng"):
      // Mất cân bằng -> bẻ cầu mạnh
      du_doan = patterns.breakDirection;
      confidence = 85;
      chi_tiet = "Mất cân bằng -> bẻ mạnh";
      break;

    default:
      // Không rõ ràng: dựa trên thống kê cân bằng
      const stats = analyzePattern(data, 15);
      if (stats.tai > stats.xiu + 2) {
        du_doan = "xỉu"; // bẻ ngược xu hướng áp đảo
        confidence = 65;
        chi_tiet = "Thống kê: đảo xu hướng Tài nhiều";
      } else if (stats.xiu > stats.tai + 2) {
        du_doan = "tài";
        confidence = 65;
        chi_tiet = "Thống kê: đảo xu hướng Xỉu nhiều";
      } else {
        du_doan = lastResult === "tài" ? "xỉu" : "tài";
        confidence = 55;
        chi_tiet = "Không rõ: đảo chiều cơ bản";
      }
      break;
  }

  // Giới hạn độ tin cậy
  confidence = Math.min(92, Math.max(55, confidence));

  // Tính tỉ lệ tài/xỉu 10 phiên gần nhất
  const stats10 = analyzePattern(data, 10);
  const tyLeTai = ((stats10.tai / stats10.total) * 100).toFixed(0) + "%";
  const tyLeXiu = ((stats10.xiu / stats10.total) * 100).toFixed(0) + "%";

  return {
    du_doan,
    do_tin_cay: confidence + "%",
    loai_cau: patterns.type,
    chi_tiet,
    ty_le_tai: tyLeTai,
    ty_le_xiu: tyLeXiu
  };
}

// ==========================
// Hàm lấy dữ liệu từ API gốc và cập nhật cache
// ==========================
async function updateData() {
  try {
    const res = await axios.get(API_URL);
    const json = res.data;

    // API mới trả về { list: [...] }
    let sessions = json.list || [];
    if (!Array.isArray(sessions) || !sessions.length) {
      console.log("Không có dữ liệu từ API");
      return;
    }

    // Sắp xếp giảm dần theo id (mới nhất trước)
    sessions.sort((a, b) => b.id - a.id);
    sessions = sessions.slice(0, 100);

    // Chuẩn hóa dữ liệu
    const parsed = sessions.map((item) => {
      const x1 = item.dices[0] || 1;
      const x2 = item.dices[1] || 1;
      const x3 = item.dices[2] || 1;
      const total = x1 + x2 + x3;
      const ket_qua = item.resultTruyenThong === "TAI" ? "tài" : "xỉu";
      return {
        phien: item.id,
        ket_qua,
        xuc_xac: `${x1}-${x2}-${x3}`,
      };
    });

    const newest = parsed[0];
    const prediction = predict(parsed);

    CACHE = {
      phien: newest.phien,
      ket_qua: newest.ket_qua,
      xuc_xac: newest.xuc_xac,
      du_doan: prediction.du_doan,
      do_tin_cay: prediction.do_tin_cay,
      cau_dang_chay: buildCau(parsed),
      loai_cau: prediction.loai_cau,
      ty_le_tai: prediction.ty_le_tai,
      ty_le_xiu: prediction.ty_le_xiu,
      chi_tiet_cau: prediction.chi_tiet
    };

    console.log("Đã cập nhật:", CACHE);
  } catch (err) {
    console.log("Lỗi API:", err.message);
  }
}

// ==========================
// API endpoint chính
// ==========================
app.get("/", (req, res) => {
  res.json(CACHE);
});

// ==========================
// API endpoint dự đoán
// ==========================
app.get("/predict", (req, res) => {
  res.json({
    status: "success",
    data: CACHE,
  });
});

// ==========================
// Tự động cập nhật mỗi 5 giây
// ==========================
updateData();
setInterval(updateData, 5000);

// ==========================
// Khởi động server
// ==========================
app.listen(PORT, () => {
  console.log(`Server running port ${PORT}`);
});