// ==========================================================
// MA TRẬN TÍNH GIÁ & QUY ĐỔI KỸ THUẬT NGÀNH IN - IN TIA CHỚP
// Nhóm 1: In nhanh kỹ thuật số | Nhóm 2: In offset | Nhóm 3: In quảng cáo
// Giá bán = (Chi phí trực tiếp + Chi phí phân bổ) / (1 - Margin%)
// ==========================================================

// ---------- 2. MA TRẬN QUY ĐỔI KỸ THUẬT CƠ BẢN ----------
const INCH_MM = 25.4;
const MM2_PER_M2 = 1000000;
const inchToMm = (inch) => inch * INCH_MM;
const areaM2 = (wMm, hMm) => (wMm * hMm) / MM2_PER_M2; // Dài (m) × Rộng (m)

/**
 * Số con trên tờ: số sản phẩm xếp vừa khổ in sau khi trừ lề và khoảng cách.
 * Thử cả 2 chiều xoay và lấy phương án nhiều con nhất.
 */
function fitOnSheet(sheetW, sheetH, itemW, itemH, margin = 0, gap = 0) {
  const usableW = sheetW - 2 * margin;
  const usableH = sheetH - 2 * margin;
  const fit = (w, h) => {
    const cols = Math.max(0, Math.floor((usableW + gap) / (w + gap)));
    const rows = Math.max(0, Math.floor((usableH + gap) / (h + gap)));
    return { cols, rows, ups: cols * rows };
  };
  const a = fit(itemW, itemH);
  const b = fit(itemH, itemW);
  const best = b.ups > a.ups ? { ...b, rotated: true } : { ...a, rotated: false };
  return { ...best, sheetW, sheetH, itemW, itemH, margin, gap };
}

// Số tờ cần in = SL thành phẩm ÷ số con/tờ (làm tròn lên)
const sheetsNeeded = (qty, ups) => Math.ceil(qty / Math.max(1, ups));

// ---------- Danh mục mặc định (giá dự phòng nếu bảng giá chưa có) ----------
// ---------- BẢNG GIÁ NGỌC MINH 2026 (In nhanh kỹ thuật số — Chuẩn 100% từ bảng giá 9 trang) ----------
// Bậc số lượng tờ (12 bậc chính + bậc 13 giữ giá bậc 12)
const DIG_TIER_MAX = [10, 30, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000];
const DIG_TIER_LABELS = ['1 - 10', '11 - 30', '31 - 100', '101 - 150', '151 - 200', '201 - 300', '301 - 500', '501 - 750', '751 - 1.000', '1.001 - 1.500', '1.501 - 2.000', '2.001 - 3.000', '3.001 - 5.000'];
const digitalTierIndex = (sheets) => {
  const i = DIG_TIER_MAX.findIndex(m => sheets <= m);
  return i < 0 ? DIG_TIER_MAX.length - 1 : i;
};

// Trang 7-8: In gia công trên giấy (đơn giá in 1 mặt, chưa gồm giấy) — đủ 12 bậc chính xác cho cả 4 khổ
const PRINT_330 = [4480, 4256, 2912, 2542, 2352, 2167, 1870, 1736, 1669, 1546, 1478, 1383];
const LAM_330   = [5140, 4806, 3517, 3092, 2847, 2607, 2255, 2066, 1999, 1876, 1808, 1713];

const PRINT_325 = [5936, 5600, 4189, 3853, 3640, 3506, 3343, 3086, 2951, 2766, 2621, 2391];
const LAM_325   = [7256, 6755, 4849, 4458, 4201, 4034, 3783, 3465, 3331, 3146, 2923, 2771];

const PRINT_320 = [6467, 6133, 4683, 4359, 4153, 4024, 3867, 3619, 3489, 3311, 3171, 2949];
const LAM_320   = [7567, 7263, 5633, 5209, 4933, 4724, 4467, 4119, 3989, 3811, 3671, 3449];

const PRINT_650 = [8904, 8400, 6284, 5780, 5460, 5259, 5015, 4629, 4427, 4149, 3932, 3587];
const LAM_650   = [10884, 10133, 7274, 6687, 6302, 6051, 5675, 5198, 4997, 4719, 4385, 4157];

const pad = (a) => [...a, a[a.length - 1]]; // bậc 3.001-5.000: giữ giá bậc cuối

const DIGITAL_SHEETS = {
  '330x360': {
    w: 330, h: 360, label: 'Khổ 33 x 36 cm', printArea: '31.7 x 34.7 cm',
    lot: 100000, side2: 2000, lamSurcharge: 800,
    print: { plain: pad(PRINT_330), lam: pad(LAM_330) },
    paper: { C115: 450, C150: 650, C200: 860, C250: 1090, C300: 1290 }
  },
  '325x430': {
    w: 325, h: 430, label: 'Khổ 32.5 x 43 cm', printArea: '31.7 x 42.4 cm',
    lot: 120000, side2: 4000, lamSurcharge: 1100,
    print: { plain: pad(PRINT_325), lam: pad(LAM_325) },
    paper: { C115: 482, C150: 680, C200: 900, C250: 1150, C300: 1400, I300: 1500 }
  },
  '320x487': {
    w: 320, h: 487, label: 'Khổ 32 x 46 / 32 x 48.7 cm', printArea: '31.7 x 45.5 - 48.1 cm',
    lot: 150000, side2: 4000, lamSurcharge: 1100,
    print: { plain: pad(PRINT_320), lam: pad(LAM_320) },
    paper: { C115: 760, C150: 970, C200: 1210, C250: 1500, C300: 1940 }
  },
  '325x650': {
    w: 325, h: 650, label: 'Khổ 32.5 x 65 cm', printArea: '31.7 x 63.5 cm',
    lot: 180000, side2: 5000, lamSurcharge: 1500,
    print: { plain: pad(PRINT_650), lam: pad(LAM_650) },
    paper: { C115: 900, C150: 1250, C200: 1650, C250: 2100, C300: 2550 }
  }
};
// Tương thích đơn cũ
DIGITAL_SHEETS['320x430'] = DIGITAL_SHEETS['325x430'];
DIGITAL_SHEETS['330x487'] = DIGITAL_SHEETS['320x487'];
// Fort/Ford đồng giá với Couche cùng định lượng; F80 tính theo C115
const DIG_PAPER_ALIAS = { F80: 'C115', F100: 'C115', F120: 'C115', F150: 'C150', F200: 'C200', F250: 'C250', F300: 'C300' };

// Trang 2-6: Bảng giá In Nhanh Decal Dạng Tờ (đã bao gồm tiền giấy, chưa VAT, phí bế demi tính riêng)
const DECAL_TIER_MAX = [7, 10, 13, 50, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000];
const DECAL_TIER_LABELS = ['1 - 7', '8 - 10', '11 - 13', '14 - 50', '51 - 100', '101 - 150', '151 - 200', '201 - 300', '301 - 500', '501 - 750', '751 - 1.000', '1.001 - 1.500', '1.501 - 2.000', '2.001 - 3.000', '3.001 - 5.000', '5.001 - 10.000'];
const DECAL_DEMI_BY_TIER = [8000, 7000, 6000, 2500, 2200, 2000, 1800, 1600, 1400, 1200, 1100, 1000, 950, 850, null, null];

const DECAL_TABLES = {
  DECAL_GIAY: {
    title: 'DECAL GIẤY DẠNG TỜ',
    subtitle: 'DECAL GIẤY',
    code: 'GFHV-70/80',
    specs: [
      'Mặt làm bằng giấy trắng mờ 70gsm đạt tiêu chuẩn FSC, có thể bị thấm nước, xé rách.',
      'Lớp đế làm bằng giấy kraft trắng 80gsm, có in logo.',
      'Lớp keo dán là loại keo nóng, bám dính chắc ngay sau khi dán. Bảo quản từ -40°C đến 70°C.'
    ],
    tierCount: 15,
    sizes: [
      {
        key: '330x360', label: '33x36cm', printArea: '31.7 x 34.7cm',
        plain: [5665, 5665, 5665, 5665, 4250, 3910, 3740, 3580, 3330, 3210, 3160, 3050, 3000, 2910, 2870],
        lam:   [6315, 6315, 6315, 6315, 4800, 4410, 4190, 3980, 3680, 3510, 3460, 3350, 3300, 3210, 3170]
      },
      {
        key: '325x430', label: '32x43cm', printArea: '31.7 x 42.4cm',
        plain: [7520, 7520, 7520, 7520, 5660, 5360, 5170, 5050, 4925, 4695, 4585, 4420, 4290, 4085, 3850],
        lam:   [8270, 8270, 8270, 8270, 6260, 5910, 5760, 5530, 5325, 5040, 4930, 4765, 4635, 4430, 4180]
      },
      {
        key: '320x487', label: '33x48,7cm', printArea: '31.7 x 48.1cm',
        plain: [7925, 7925, 7925, 7925, 6065, 5765, 5575, 5455, 5330, 5100, 4990, 4825, 4695, 4490, 4380],
        lam:   [8925, 8925, 8925, 8925, 6915, 6515, 6255, 6055, 5830, 5500, 5390, 5225, 5095, 4890, 4680]
      }
    ]
  },
  DECAL_NHUA: {
    title: 'DECAL NHỰA DẠNG TỜ',
    subtitle: 'DECAL NHỰA MỜ',
    code: 'NMWV-54/140',
    specs: [
      'Mặt decal là màng nhựa tổng hợp màu trắng mờ 54µm, kháng nước, không rách.',
      'Lớp đế bằng giấy kraft trắng 140gsm, có in logo.',
      'Lớp keo nước, mới dán có thể bóc ra dễ dàng. Sử dụng từ -20°C đến 80°C.'
    ],
    tierCount: 15,
    sizes: [
      {
        key: '330x360', label: '33x36cm', printArea: '31.7 x 34.7cm',
        plain: [6270, 6270, 6270, 6270, 4850, 4750, 4560, 4380, 4110, 3980, 3920, 3800, 3730, 3640, 3550],
        lam:   [8140, 8140, 8140, 8140, 6390, 5850, 5495, 5205, 4880, 4726, 4646, 4526, 4456, 4366, 4275]
      },
      {
        key: '330x390', label: '33x39cm', printArea: '31.7 x 37.8cm',
        plain: [6615, 6615, 6615, 6615, 5200, 4860, 4690, 4530, 4280, 4160, 4110, 4000, 3950, 3860, 3820],
        lam:   [8520, 8520, 8520, 8520, 6790, 6030, 5623, 5363, 5060, 4908, 4823, 4713, 4663, 4573, 4515]
      },
      {
        key: '325x430', label: '32x43cm', printArea: '31.7 x 42.4cm',
        plain: [8180, 8180, 8180, 8180, 6320, 6020, 5830, 5710, 5585, 5355, 5245, 5080, 4950, 4745, null],
        lam:   [10180, 10180, 10180, 10180, 8020, 7320, 6820, 6610, 6435, 6165, 6005, 5840, 5710, 5505, null]
      },
      {
        key: '320x487', label: '33x48,7cm', printArea: '31.7 x 48.1cm',
        plain: [8610, 8610, 8610, 8610, 6750, 6450, 6260, 6140, 6015, 5785, 5675, 5510, 5380, 5175, null],
        lam:   [11550, 11550, 11550, 11550, 8850, 8265, 7760, 7350, 7035, 6670, 6560, 6395, 6265, 6065, null]
      }
    ]
  },
  DECAL_7MAU: {
    title: 'DECAL NHỰA 7 MÀU',
    subtitle: 'DECAL XI 7 MÀU - KHỔ GIẤY 33 X 39CM',
    code: 'XI-7MAU-33x39',
    specs: [
      'Mặt màng nhựa PET màu PP, độ dày 25µm, kháng nước, không rách.',
      'Lớp đế giấy kraft trắng 170gsm, có in logo.',
      'Lớp keo nước, mới dán có thể bóc ra dễ dàng. Bảo quản từ -20°C đến 60°C.'
    ],
    tierCount: 15,
    sizes: [
      {
        key: '330x390', label: '33x39cm', printArea: '31.7 x 37.8cm',
        plain: [6965, 6965, 6965, 6965, 5550, 5210, 5040, 4880, 4630, 4510, 4460, 4350, 4300, 4210, 4170],
        lam:   [8870, 8870, 8870, 8870, 7140, 6380, 5973, 5713, 5410, 5258, 5173, 5063, 5013, 4923, 4865]
      }
    ]
  },
  DECAL_XIBAC: {
    title: 'DECAL NHỰA XI BẠC',
    subtitle: 'DECAL XI BẠC MỜ - KHỔ GIẤY 33 X 39CM',
    code: 'XMWV-25/170',
    specs: [
      'Mặt màng nhựa PET màu bạc mờ, độ dày 25µm, kháng nước, không rách.',
      'Lớp đế giấy kraft trắng 170gsm, có in logo.',
      'Lớp keo nước, mới dán có thể bóc ra dễ dàng. Bảo quản từ -20°C đến 60°C.'
    ],
    tierCount: 15,
    sizes: [
      {
        key: '330x390', label: '33x39cm', printArea: '31.7 x 37.8cm',
        plain: [6815, 6815, 6815, 6815, 5400, 5060, 4890, 4730, 4480, 4360, 4310, 4200, 4150, 4060, 4020],
        lam:   [8720, 8720, 8720, 8720, 6990, 6230, 5823, 5563, 5260, 5108, 5023, 4913, 4863, 4773, 4715]
      }
    ]
  },
  DECAL_VO: {
    title: 'DECAL VỠ DẠNG TỜ',
    subtitle: 'DECAL VỠ DẺO - KHỔ GIẤY 32 X 35.3CM',
    code: 'VDWV-70/170',
    specs: [
      'Mặt niêm phong dày 20µm, sau khi dán lên sản phẩm dễ vỡ vụn khi bị bóc gỡ.',
      'Lớp đế giấy kraft trắng 160gsm, có in logo.',
      'Lớp keo dầu. Bảo quản, sử dụng từ -20°C đến 60°C.'
    ],
    tierCount: 16,
    sizes: [
      {
        key: '320x353', label: '32x35.3cm', printArea: '31.7 x 34.7cm',
        plain: [13200, 13200, 13200, 13200, 11700, 11600, 11450, 11250, 11000, 10850, 10800, 10700, 10600, 10500, 10400, 10300],
        lam:   [15000, 15000, 15000, 15000, 13300, 12700, 12400, 12100, 11750, 11550, 11500, 11400, 11300, 11200, 11150, 11050]
      }
    ]
  }
};

// Trang 1: In tài liệu giấy Fort & Ép keo
const BOOK_PRINT_RATES = [
  { stt: 1, name: 'Giấy For 70 - In trắng đen', unit: '1 tờ', cost: 300, note: '' },
  { stt: 2, name: 'Giấy For 80 - In trắng đen', unit: '1 tờ', cost: 350, note: '' },
  { stt: 3, name: 'Giấy For 80 - In Màu (Ít màu)', unit: '1 tờ - 2 mặt', cost: 2200, note: 'In sách SL nhiều' },
  { stt: 4, name: 'Giấy For 80 - In Màu (Nhiều màu)', unit: '1 tờ - 2 mặt', cost: 2600, note: 'In Konica' },
  { stt: 5, name: 'Giấy For 80 - In Màu (Nhiều màu)', unit: '1 tờ - 1 mặt', cost: 1500, note: 'In Konica' }
];

// Trang 9: Bảng giá In - Bế Máy Cắt Mẫu AVITECH (In 1 mặt)
const AVITECH_TABLES = {
  rows: [
    { label: 'Từ 1 đến 5 tờ (tính theo lô)', isLot: true, p33x36: 100000, p32x43: 120000, p32x48: 150000 },
    { label: 'Từ tờ thứ 6 đến 10', isLot: false, p33x36: 10500, p32x43: 12000, p32x48: 12500 },
    { label: 'Từ tờ thứ 11 đến 20', isLot: false, p33x36: 9000, p32x43: 10500, p32x48: 11000 },
    { label: 'Từ tờ thứ 21 đến 30', isLot: false, p33x36: 7500, p32x43: 9500, p32x48: 10000 },
    { label: 'Từ tờ thứ 31 đến 50', isLot: false, p33x36: 6500, p32x43: 8500, p32x48: 9000 },
    { label: 'Từ tờ thứ 51 đến 100', isLot: false, p33x36: 6000, p32x43: 8000, p32x48: 8500 }
  ],
  notes: [
    'In 2 mặt: Khổ 33x36 cộng thêm 2.000đ/tờ; khổ 32x43cm / 33x48cm cộng thêm 4.000đ/tờ.',
    'Cán màng: Khổ 33x36 cộng thêm 800đ/tờ; khổ 32x43cm / 33x48cm cộng thêm 1.100đ/tờ.',
    'Công thức tính: VD 15 tờ = Giá 10 tờ × đơn giá + Giá lô 1-5 tờ. Trên 100 tờ không tính tiền lô.'
  ]
};

// Phí bế demi theo số tờ: [cận trên, đ/tờ]
const DEMI_TIERS = [[7, 8000], [10, 7000], [13, 6000], [50, 2500], [100, 2200], [150, 2000], [200, 1800], [300, 1600], [500, 1400], [750, 1200], [1000, 1100], [1500, 1000], [2000, 950], [3000, 850]];
// Ép keo nhiệt theo số cuốn: [cận trên, đ/cuốn]
const GLUE_A4 = [[1, 40000], [2, 30000], [10, 25000], [50, 16000], [100, 13000], [Infinity, 12000]];
const GLUE_A5 = [[5, 20000], [10, 15000], [50, 11000], [100, 9000], [Infinity, 8000]];

const OFFSET_SHEETS = {
  // Tờ in trên máy (cắt từ giấy lớn 65x86 / 79x109)
  '430x650': { w: 430, h: 650, parentPerSheet: 2, parent: '650x860', label: '43 x 65 cm (1/2 khổ 65x86)' },
  '325x430': { w: 325, h: 430, parentPerSheet: 4, parent: '650x860', label: '32.5 x 43 cm (1/4 khổ 65x86)' },
  '545x790': { w: 545, h: 790, parentPerSheet: 2, parent: '790x1090', label: '54.5 x 79 cm (1/2 khổ 79x109)' },
  '395x545': { w: 395, h: 545, parentPerSheet: 4, parent: '790x1090', label: '39.5 x 54.5 cm (1/4 khổ 79x109)' }
};

// ---------- BẢNG GIÁ IN OFFSET GỐC (In Thành Danh Master Data — Chuẩn 100% từ inthanhdanh.com) ----------
// Quy tắc in Offset ghép bài:
// - Đúng bậc: lấy đúng giá bậc đó.
// - Dưới bậc tối thiểu: tính giá bậc tối thiểu.
// - Giữa 2 bậc: làm tròn lên bậc kế tiếp (thực tế xưởng chạy kẽm theo bậc trên).
// - Vượt bậc lớn nhất: giữ đơn giá bậc cuối.
const OFFSET_PRICE_TABLES = {
  FLYER_A5: { label: 'Tờ rơi A5 (14.8x20.5cm) in 2 mặt', unit: 'tờ', lamA4Factor: 0.5, variants: {
    C100: [[1000, 490000], [2000, 620000], [4000, 850000], [6000, 1100000], [10000, 1620000], [20000, 2970000]],
    C150: [[1000, 570000], [2000, 720000], [4000, 970000], [6000, 1320000], [10000, 1970000], [20000, 3850000]],
    C200: [[1000, 770000], [2000, 970000], [4000, 1270000], [6000, 1670000], [10000, 2500000], [20000, 4700000]],
    C300: [[200, 570000], [500, 770000], [1000, 1270000], [2000, 1700000], [4000, 2300000], [6000, 2800000], [10000, 3900000], [20000, 6800000]] } },
  FLYER_A4: { label: 'Tờ rơi A4 (20.5x29.3cm) in 2 mặt', unit: 'tờ', lamA4Factor: 1, variants: {
    C100: [[500, 490000], [1000, 620000], [2000, 850000], [3000, 1100000], [5000, 1620000], [10000, 2970000]],
    C150: [[500, 570000], [1000, 720000], [2000, 970000], [3000, 1320000], [5000, 1970000], [10000, 3850000]],
    C200: [[500, 770000], [1000, 970000], [2000, 1270000], [3000, 1670000], [5000, 2500000], [10000, 4700000]],
    C300: [[200, 920000], [500, 1270000], [1000, 1700000], [2000, 2300000], [3000, 2800000], [5000, 3900000], [10000, 6800000]] } },
  NAMECARD: { label: 'Namecard C300 cán mờ 2 mặt 90x54mm (hộp 100 cái)', unit: 'hộp', includesLamination: true, variants: {
    C300: [[2, 80000], [5, 120000], [10, 170000], [20, 300000], [50, 700000], [100, 1300000]] } },
  FOLDER: { label: 'Folder C300 22x31x7cm cán mờ 1 mặt', unit: 'cái', includesLamination: true, variants: {
    C300: [[200, 2500000], [500, 3000000], [1000, 4000000], [2000, 6800000], [3000, 9000000], [5000, 14000000]] } },
  ENVELOPE_S: { label: 'Bao thư nhỏ 12x22cm (chưa keo nắp)', unit: 'cái', flapGlueCost: 120, lamA4Factor: 0.5, variants: {
    F100: [[1000, 850000], [2000, 1500000], [3000, 2200000], [5000, 3100000], [10000, 5000000]],
    F120: [[1000, 950000], [2000, 1650000], [3000, 2400000], [5000, 3400000], [10000, 5500000]] } },
  ENVELOPE_M: { label: 'Bao thư trung 17x23cm (chưa keo nắp)', unit: 'cái', flapGlueCost: 120, lamA4Factor: 0.7, variants: {
    F100: [[1000, 1250000], [2000, 2100000], [3000, 3000000], [5000, 4000000], [10000, 6400000]],
    F120: [[1000, 1350000], [2000, 2200000], [3000, 3100000], [5000, 4300000], [10000, 7000000]] } },
  ENVELOPE_L: { label: 'Bao thư lớn A4 25x34cm (chưa keo nắp)', unit: 'cái', flapGlueCost: 150, lamA4Factor: 1.2, variants: {
    F100: [[1000, 1900000], [2000, 3500000], [3000, 4600000], [5000, 6300000], [10000, 10900000]],
    F120: [[1000, 2000000], [2000, 3700000], [3000, 4900000], [5000, 6800000], [10000, 12000000]] } },
  LETTERHEAD: { label: 'Tiêu đề thư A4 (21x29.7cm) in 1 mặt', unit: 'tờ', lamA4Factor: 1, variants: {
    F100: [[1000, 800000], [2000, 1400000], [3000, 1700000], [5000, 2400000], [10000, 3200000]],
    F120: [[1000, 900000], [2000, 1600000], [3000, 2000000], [5000, 2600000], [10000, 3500000]] } },
  CATALOGUE: { label: 'Catalogue A4 bìa C300 cán mờ 1 mặt, ruột C150, bấm ghim', unit: 'cuốn', includesLamination: true, variants: {
    P8:  [[300, 3200000], [500, 3400000], [1000, 4100000], [2000, 6100000], [3000, 7900000]],
    P12: [[300, 3700000], [500, 4100000], [1000, 5100000], [2000, 7500000], [3000, 9800000]],
    P16: [[300, 5100000], [500, 5600000], [1000, 6800000], [2000, 9700000], [3000, 12600000]],
    P20: [[300, 5300000], [500, 5900000], [1000, 7400000], [2000, 10900000], [3000, 13800000]],
    P24: [[300, 6500000], [500, 7100000], [1000, 8800000], [2000, 12700000], [3000, 16400000]],
    P28: [[300, 7000000], [500, 7800000], [1000, 9900000], [2000, 13900000], [3000, 18300000]],
    P32: [[300, 8500000], [500, 9300000], [1000, 11600000], [2000, 16200000], [3000, 21000000]],
    P36: [[300, 8800000], [500, 9700000], [1000, 12100000], [2000, 17500000], [3000, 22700000]],
    P40: [[300, 9800000], [500, 10800000], [1000, 13700000], [2000, 19400000], [3000, 25100000]],
    P44: [[300, 10500000], [500, 11500000], [1000, 14600000], [2000, 20800000], [3000, 27000000]],
    P48: [[300, 11900000], [500, 13000000], [1000, 16300000], [2000, 23000000], [3000, 29700000]],
    P52: [[300, 12100000], [500, 13400000], [1000, 16900000], [2000, 24100000], [3000, 31300000]] } },
  VOUCHER: { label: 'Voucher C300 cán mờ', unit: 'cái', includesLamination: true, variants: {
    '5.4x18.2cm': [[200, 170000], [500, 250000], [1000, 370000], [2000, 620000], [5000, 1370000], [10000, 2620000]],
    '7x16cm':     [[200, 260000], [500, 350000], [1000, 520000], [2000, 820000], [5000, 1870000], [10000, 3850000]],
    '9x20cm':     [[200, 340000], [500, 450000], [1000, 650000], [2000, 1120000], [5000, 2520000], [10000, 5070000]] } },
  TAG: { label: 'Tag treo C300 cán mờ, vuông/chữ nhật đục 1 lỗ', unit: 'cái', includesLamination: true, variants: {
    '45x45mm': [[200, 100000], [500, 130000], [1000, 180000], [2000, 260000], [5000, 670000], [10000, 1100000]],
    '27x90mm': [[200, 110000], [500, 140000], [1000, 170000], [2000, 270000], [5000, 700000], [10000, 1150000]],
    '54x90mm': [[200, 120000], [500, 150000], [1000, 200000], [2000, 370000], [5000, 850000], [10000, 1600000]] } },
  RED_ENVELOPE: { label: 'Bao lì xì C150 (8 x 16 nắp 2.5 cm)', unit: 'cái', includesLamination: true, variants: {
    NO_LAM: [[1000, 900000], [2000, 1500000], [3000, 2100000], [5000, 3000000], [10000, 4600000], [20000, 9000000]],
    LAM:    [[1000, 1000000], [2000, 1800000], [3000, 2500000], [5000, 3600000], [10000, 5500000], [20000, 10500000]] } }
};

function tablePrice(points, qty) {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const exact = pts.find(p => p[0] === qty);
  if (exact) return { cost: exact[1], billedQty: exact[0], note: `đúng bậc ${exact[0].toLocaleString('vi-VN')}` };
  if (qty < pts[0][0]) return { cost: pts[0][1], billedQty: pts[0][0], note: `dưới bậc tối thiểu → tính giá bậc ${pts[0][0].toLocaleString('vi-VN')}` };
  const last = pts[pts.length - 1];
  if (qty > last[0]) return { cost: Math.round(last[1] / last[0] * qty), billedQty: qty, note: `vượt bậc ${last[0].toLocaleString('vi-VN')} → giữ đơn giá ${fmt(last[1] / last[0])}` };
  // In Offset ghép bài: đặt lẻ giữa 2 bậc → làm tròn lên bậc kế tiếp (đúng giá xưởng thực tế)
  const ceilPt = pts.find(p => p[0] >= qty) || last;
  return { cost: ceilPt[1], billedQty: ceilPt[0], note: `SL lẻ → làm tròn lên bậc ${ceilPt[0].toLocaleString('vi-VN')}` };
}

function appendOffsetFinishings(lines, fin, { qty, baseSheets, hasBackCover, P }) {
  if (!Array.isArray(fin) || !fin.length) return;
  if (fin.includes('CORNER_ROUND')) {
    lines.push({ group: 'Gia công', name: `Bo 4 góc (${qty.toLocaleString('vi-VN')} cái)`, cost: round(qty * P('CORNER_ROUND', 150)) });
  }
  if (fin.includes('DIE_CUT_DEMI')) {
    const sheets = Math.max(1, baseSheets || Math.ceil(qty / 10));
    const demi = DEMI_TIERS.find(t => sheets <= t[0]) || DEMI_TIERS[DEMI_TIERS.length - 1];
    lines.push({ group: 'Gia công', name: `Bế demi (${sheets.toLocaleString('vi-VN')} tờ × ${fmt(demi[1])})`, cost: Math.max(P('DIE_CUT_DEMI_MIN', 50000), round(sheets * demi[1])) });
  }
  if (fin.includes('DIE_CUT')) {
    const sheets = Math.max(1, baseSheets || Math.ceil(qty / 4));
    lines.push({ group: 'Gia công', name: 'Khuôn bế', cost: P('OFF_DIE_MOLD', 350000) });
    lines.push({ group: 'Gia công', name: `Công bế (${sheets.toLocaleString('vi-VN')} tờ)`, cost: Math.max(P('OFF_DIE_MIN', 150000), round(Math.ceil(sheets / 1000) * P('OFF_DIE_PER_1000', 120000))) });
  }
  if (fin.includes('FOLD')) {
    lines.push({ group: 'Gia công', name: `Gấp (${qty.toLocaleString('vi-VN')} tờ)`, cost: Math.max(P('OFF_FOLD_MIN', 50000), round(qty * P('OFF_FOLD', 30))) });
  }
  if (fin.includes('STAPLE_SADDLE')) {
    lines.push({ group: 'Gia công', name: `Đóng ghim (${qty.toLocaleString('vi-VN')} cuốn)`, cost: round(qty * P('OFF_STAPLE', 400)) });
  }
  if (fin.includes('SPIRAL_BIND')) {
    lines.push({ group: 'Gia công', name: `Đóng lò xo (${qty.toLocaleString('vi-VN')} cuốn)`, cost: round(qty * P('SPIRAL_BIND', 7000)) });
  }
  if (fin.includes('GLUE_BIND_A4') || fin.includes('GLUE_BIND_A5')) {
    const a4 = fin.includes('GLUE_BIND_A4');
    const tiers = a4 ? GLUE_A4 : GLUE_A5;
    const unit = (tiers.find(t => qty <= t[0]) || tiers[tiers.length - 1])[1];
    lines.push({ group: 'Gia công', name: `Ép keo nhiệt ${a4 ? 'A4' : 'A5'} (${qty.toLocaleString('vi-VN')} cuốn × ${fmt(unit)})`, cost: round(qty * unit) });
    if (a4 && qty <= 20) lines.push({ group: 'Thiết lập', name: 'Phí mở máy keo nhiệt', cost: 40000 });
    if (hasBackCover) lines.push({ group: 'Gia công', name: `Bìa 2 mặt (${qty.toLocaleString('vi-VN')} × ${fmt(a4 ? 4000 : 2000)})`, cost: round(qty * (a4 ? 4000 : 2000)) });
  }
  if (fin.includes('PERFECT_BIND')) {
    lines.push({ group: 'Gia công', name: `Đóng keo gáy (${qty.toLocaleString('vi-VN')} cuốn)`, cost: round(qty * P('OFF_PERFECT_BIND', 2500)) });
  }
  if (fin.includes('GLUE_BOX')) {
    lines.push({ group: 'Gia công', name: `Dán hộp/bao thư (${qty.toLocaleString('vi-VN')} cái)`, cost: Math.max(100000, round(qty * P('OFF_GLUE', 150))) });
  }
}

function calcOffsetTable(input, P) {
  const qty = Math.max(1, parseInt(input.quantity) || 1);
  const tbl = OFFSET_PRICE_TABLES[input.offsetProduct];
  const variantKey = tbl.variants[input.offsetVariant] ? input.offsetVariant : Object.keys(tbl.variants)[0];
  const { cost, billedQty, note } = tablePrice(tbl.variants[variantKey], qty);
  const variantLabel = variantKey.startsWith('P') ? `${variantKey.slice(1)} trang` : (variantKey === 'NO_LAM' ? 'Không cán màng' : (variantKey === 'LAM' ? 'Cán màng' : variantKey));
  const lines = [{ group: 'In', name: `${tbl.label} — ${variantLabel}, ${qty.toLocaleString('vi-VN')} ${tbl.unit} (${note})`, cost }];
  const fin = Array.isArray(input.finishing) ? input.finishing : [];

  // Cán màng bổ sung cho bảng Offset chưa bao gồm cán màng (vd: Tờ rơi A4/A5, Tiêu đề thư...)
  // Quy chuẩn: 1.000 tờ A4 cán màng 2 mặt = 240.000đ vốn NCC (= +400.000đ giá bán ở biên lợi nhuận 40%)
  const lam = input.lamination || 'NONE';
  let lamLabel = '';
  if (lam !== 'NONE' && !tbl.includesLamination) {
    const lamSides = lam.endsWith('_1S') ? 1 : 2;
    const lamType = lam.startsWith('MATTE') ? 'mờ' : 'bóng';
    const lamQty = Math.max(qty, billedQty || qty);
    const a4Equiv = lamQty * (tbl.lamA4Factor || 1);
    const ratePer1000A4_2S = P('OFF_LAM_A4_2S_1000', 240000);
    const lamCost = round(a4Equiv * (ratePer1000A4_2S / 1000) * (lamSides / 2));
    lamLabel = `Cán màng ${lamType} ${lamSides} mặt`;
    lines.push({
      group: 'Gia công',
      name: `${lamLabel} (${lamQty.toLocaleString('vi-VN')} ${tbl.unit})`,
      cost: lamCost
    });
  }

  // Keo nắp bao thư theo bảng Thành Danh (+120đ nhỏ/trung, +150đ A4) khi tích "Dán hộp/bao thư"
  let filteredFin = fin;
  if (tbl.flapGlueCost && fin.includes('GLUE_BOX')) {
    lines.push({
      group: 'Gia công',
      name: `Keo nắp bao thư (${qty.toLocaleString('vi-VN')} cái × ${fmt(tbl.flapGlueCost)})`,
      cost: round(qty * tbl.flapGlueCost)
    });
    filteredFin = fin.filter(f => f !== 'GLUE_BOX');
  }
  appendOffsetFinishings(lines, filteredFin, { qty, baseSheets: Math.max(1, Math.ceil(qty / 10)), hasBackCover: false, P });

  return {
    lines,
    finalizeArgs: { minOrder: 0 },
    offsetMode: 'table',
    layout: null,
    metrics: [
      ['Sản phẩm', tbl.label],
      ['Biến thể', variantLabel],
      ['Số lượng', `${qty.toLocaleString('vi-VN')} ${tbl.unit}`],
      ...(lamLabel ? [['Cán màng', lamLabel]] : []),
      ['Giá gốc NCC', `${fmt(cost)} (${fmt(cost / qty)}/${tbl.unit})`],
      ['Cách tính', `Bảng giá In Thành Danh — ${note}`]
    ],
    impositionNote: `Giá theo bảng In Thành Danh: ${tbl.label}, ${variantLabel}${lamLabel ? `, ${lamLabel}` : ''}.`,
    specs: `Offset, ${tbl.label}, ${variantLabel}${lamLabel ? `, ${lamLabel}` : ''}`,
    billedQty
  };
}

// ---------- BẢNG GIÁ IN QUẢNG CÁO GỐC (24 dòng chuẩn bảng giá xưởng) ----------
const LF_WORKSHOP_TABLE = [
  { stt: 1,  name: 'Bạt hiflex 3.2dzem',                          cost: 40000,  note: 'File khách gửi',             extraNote: 'Có gia công: đóng khoen, dán biên, dán xỏ cây cộng thêm 5.000đ/m²', group: 'HIFLEX' },
  { stt: 2,  name: 'Bạt Hiflex Đế Xám',                           cost: 50000,  note: 'File khách gửi',             group: 'HIFLEX' },
  { stt: 3,  name: 'Bạt hiflex 3.2dzem',                          cost: 50000,  note: 'File thiết kế đơn giản',     group: 'HIFLEX' },
  { stt: 4,  name: 'Bạt Hiflex Đế Xám',                           cost: 60000,  note: 'File thiết kế đơn giản',     group: 'HIFLEX' },
  { stt: 5,  name: 'Decal trong/Decal sữa không cán',             cost: 65000,  note: 'Áp dụng dưới 100m²',         group: 'DECAL' },
  { stt: 6,  name: 'Decal trong/Decal sữa cán bóng/mờ',           cost: 75000,  note: 'Áp dụng dưới 100m²',         group: 'DECAL' },
  { stt: 7,  name: 'Decal trong/Decal sữa không cán',             cost: 60000,  note: 'Áp dụng từ 100 -> 200m²',    group: 'DECAL' },
  { stt: 8,  name: 'Decal trong/Decal sữa cán bóng/mờ',           cost: 70000,  note: 'Áp dụng từ 100 -> 200m²',    group: 'DECAL' },
  { stt: 9,  name: 'Decal trong/Decal sữa không cán',             cost: 55000,  note: 'Áp dụng trên 200m²',         group: 'DECAL' },
  { stt: 10, name: 'Decal trong/Decal sữa cán bóng/mờ',           cost: 65000,  note: 'Áp dụng trên 200m²',         group: 'DECAL' },
  { stt: 11, name: 'Decal 3M in mực dầu',                         cost: 200000, note: '',                           group: 'DECAL' },
  { stt: 12, name: 'Decal trong cán sữa',                         cost: 100000, note: '',                           group: 'DECAL' },
  { stt: 13, name: 'PP trong nhà cán màng (Bóng/Mờ)',             cost: 60000,  note: 'Áp dụng dưới 100m²',         group: 'PP' },
  { stt: 14, name: 'PP ngoài trời cán màng (Bóng/Mờ)',            cost: 85000,  note: 'Áp dụng dưới 100m²',         group: 'PP' },
  { stt: 15, name: 'PP trong nhà cán màng (Bóng/Mờ)',             cost: 55000,  note: 'Áp dụng từ 100 -> 200m²',    group: 'PP' },
  { stt: 16, name: 'PP ngoài trời cán màng (Bóng/Mờ)',            cost: 80000,  note: 'Áp dụng từ 100 -> 200m²',    group: 'PP' },
  { stt: 17, name: 'PP trong nhà cán màng (Bóng/Mờ)',             cost: 50000,  note: 'Áp dụng trên 200m²',         group: 'PP' },
  { stt: 18, name: 'PP ngoài trời cán màng (Bóng/Mờ)',            cost: 75000,  note: 'Áp dụng trên 200m²',         group: 'PP' },
  { stt: 19, name: 'Backlit film trong nhà (không keo)',          cost: 90000,  note: '',                           group: 'BACKLIT' },
  { stt: 20, name: 'Backlit film ngoài trời (không keo)',         cost: 110000, note: '',                           group: 'BACKLIT' },
  { stt: 21, name: 'Backlit film trong nhà cán keo mặt trước',    cost: 120000, note: '',                           group: 'BACKLIT' },
  { stt: 22, name: 'Backlit film ngoài trời cán keo mặt trước',   cost: 140000, note: '',                           group: 'BACKLIT' },
  { stt: 23, name: 'Canvas thường in mực dầu',                    cost: 150000, note: '',                           group: 'CANVAS' },
  { stt: 24, name: 'Vải Silk',                                    cost: 150000, note: '',                           group: 'SILK' }
];

const LF_MATERIALS = {
  HIFLEX:            { name: 'Bạt Hiflex 3.2dzem',                         code: 'LF_HIFLEX',          cost: 40000,  rolls: [1600, 2200, 3200], isHiflex: true },
  HIFLEX_GRAY:       { name: 'Bạt Hiflex Đế Xám',                          code: 'LF_HIFLEX_GRAY',     cost: 50000,  rolls: [1600, 2200, 3200], isHiflex: true },
  PP:                { name: 'PP trong nhà cán bóng/mờ',                   code: 'LF_PP',              cost: 60000,  rolls: [914, 1070, 1270, 1520], includesLamination: true, tiers: [[100, 60000], [200, 55000], [Infinity, 50000]] },
  PP_OUTDOOR:        { name: 'PP ngoài trời cán bóng/mờ',                  code: 'LF_PP_OUTDOOR',      cost: 85000,  rolls: [914, 1070, 1270, 1520], includesLamination: true, tiers: [[100, 85000], [200, 80000], [Infinity, 75000]] },
  DECAL:             { name: 'Decal trong / Decal sữa',                    code: 'LF_DECAL',           cost: 65000,  rolls: [1070, 1270, 1520], tiers: [[100, 65000], [200, 60000], [Infinity, 55000]] },
  DECAL_MILK_LAM:    { name: 'Decal trong cán sữa',                        code: 'LF_DECAL_MILK_LAM',  cost: 100000, rolls: [1070, 1270, 1520], includesLamination: true },
  DECAL_3M:          { name: 'Decal 3M in mực dầu',                        code: 'LF_DECAL_3M',        cost: 200000, rolls: [1070, 1270, 1520] },
  BACKLIT:           { name: 'Backlit film trong nhà (không keo)',         code: 'LF_BACKLIT',         cost: 90000,  rolls: [914, 1070, 1270] },
  BACKLIT_OUT:       { name: 'Backlit film ngoài trời (không keo)',        code: 'LF_BACKLIT_OUT',     cost: 110000, rolls: [914, 1070, 1270] },
  BACKLIT_GLUE:      { name: 'Backlit film trong nhà cán keo mặt trước',   code: 'LF_BACKLIT_GLUE',    cost: 120000, rolls: [914, 1070, 1270] },
  BACKLIT_OUT_GLUE:  { name: 'Backlit film ngoài trời cán keo mặt trước',  code: 'LF_BACKLIT_OUT_GLUE',cost: 140000, rolls: [914, 1070, 1270] },
  CANVAS:            { name: 'Canvas thường in mực dầu',                   code: 'LF_CANVAS',          cost: 150000, rolls: [914, 1070, 1270] },
  SILK:              { name: 'Vải Silk',                                   code: 'LF_SILK',            cost: 150000, rolls: [914, 1070, 1270] },
  POSTER:            { name: 'Poster giấy ảnh',                            code: 'LF_POSTER',          cost: 60000,  rolls: [610, 914, 1070] }
};

function buildPriceLookup(db, priceListId = null) {
  const map = {};
  try {
    db.prepare('SELECT code, base_cost FROM print_configs').all().forEach(r => { map[r.code] = r.base_cost; });
    if (priceListId && priceListId !== 'DEFAULT') {
      db.prepare('SELECT config_code, base_cost FROM price_list_items WHERE price_list_id = ?')
        .all(priceListId)
        .forEach(r => { map[r.config_code] = r.base_cost; });
    }
  } catch (e) { /* bảng chưa có -> dùng giá dự phòng */ }
  return (code, fallback) => (map[code] !== undefined && map[code] !== null ? Number(map[code]) : fallback);
}

const round = (n) => Math.round(n);
const roundK = (n) => Math.ceil(n / 1000) * 1000; // làm tròn lên nghìn đồng

// Hoàn thiện giá bán: chi phí phân bổ, lợi nhuận mục tiêu, giá tối thiểu, chiết khấu lô
function finalize({ lines, quantity, overheadPercent, marginPercent, minOrder = 0, volumeDiscountPct = 0 }) {
  const directCost = lines.reduce((s, l) => s + (l.cost || 0), 0);
  const overheadRate = Math.max(0, (parseFloat(overheadPercent) || 0) / 100);
  const overheadCost = round(directCost * overheadRate);
  const totalCost = directCost + overheadCost;
  const marginRate = Math.min(0.9, Math.max(0, (parseFloat(marginPercent) || 0) / 100));

  let selling = totalCost / (1 - marginRate);
  if (volumeDiscountPct > 0) selling = selling * (1 - volumeDiscountPct / 100);
  let minApplied = false;
  if (selling < minOrder) { selling = minOrder; minApplied = true; }
  // Không bán dưới giá vốn
  if (selling < totalCost) selling = totalCost;
  const suggestedSellingPrice = roundK(selling);
  const grossProfit = suggestedSellingPrice - totalCost;

  return {
    directCost: round(directCost),
    overheadCost,
    appliedOverheadPct: Math.round(overheadRate * 10000) / 100,
    totalCost: round(totalCost),
    unitCost: round(totalCost / quantity),
    suggestedSellingPrice,
    unitPrice: round(suggestedSellingPrice / quantity),
    grossProfit: round(grossProfit),
    actualMargin: suggestedSellingPrice ? Math.round((grossProfit / suggestedSellingPrice) * 100) : 0,
    minOrderApplied: minApplied,
    minOrder,
    volumeDiscountPct
  };
}

// ==========================================================
// NHÓM 1 — IN NHANH KỸ THUẬT SỐ
// Cơ sở: số tờ thành phẩm, số mặt in, khổ giấy, SL, giá tối thiểu, gia công
// ==========================================================
function calcDigital(input, P) {
  const qty = Math.max(1, parseInt(input.quantity) || 1);
  const pcsPerUnit = Math.max(1, parseInt(input.pcsPerUnit) || 1); // vd: namecard 1 hộp = 100 con
  const totalPieces = qty * pcsPerUnit;
  const w = parseFloat(input.width) || 148;
  const h = parseFloat(input.height) || 210;
  const sides = parseInt(input.printSides) === 1 ? 1 : 2;
  const sheet = DIGITAL_SHEETS[input.sheetSize] || DIGITAL_SHEETS['325x430'];
  const margin = P('DIG_MARGIN_MM', 3);   // lề kẹp/lề không in được
  const gap = P('DIG_GAP_MM', 0);         // khoảng cách + tràn lề

  const layout = fitOnSheet(sheet.w, sheet.h, w, h, margin, gap);
  if (layout.ups < 1) throw new Error(`Kích thước ${w}x${h}mm vượt khổ in ${sheet.label}. Hãy chuyển sang In quảng cáo.`);

  // Nhà cung cấp tính theo số tờ đặt in (không cộng hao hụt riêng)
  const sheets = sheetsNeeded(totalPieces, layout.ups);
  const impressions = sheets * sides; // 2 mặt = 2 lượt in; bậc giá & tiền lô tính theo số lượt in
  const tierIdx = digitalTierIndex(impressions);
  const tierLabel = DIG_TIER_LABELS[tierIdx];

  const paperCode = String(input.paper || 'C150').toUpperCase();
  const resolveDecalKey = (code) => {
    if (DECAL_TABLES[code]) return code;
    if (!code.includes('DECAL')) return null;
    if (code.includes('NHUA') || code.includes('SUA') || code.includes('TRONG')) return 'DECAL_NHUA';
    if (code.includes('7MAU') || code.includes('HOLO')) return 'DECAL_7MAU';
    if (code.includes('XI') || code.includes('BAC') || code.includes('VANG')) return 'DECAL_XIBAC';
    if (code.includes('VO') || code.includes('BAO_HANH')) return 'DECAL_VO';
    return 'DECAL_GIAY';
  };
  const decalKey = resolveDecalKey(paperCode);
  const isDecal = !!decalKey;
  const lam = input.lamination || 'NONE';
  const hasLam = lam !== 'NONE';
  const lamSides = lam.endsWith('_1S') ? 1 : 2;

  const lines = [];
  if (isDecal) {
    // Bảng giá Decal dạng tờ Ngọc Minh 2026 (đã bao gồm tiền giấy decal, chưa gồm bế demi)
    const dTbl = DECAL_TABLES[decalKey];
    const dSize = dTbl.sizes.find(s => s.key === (input.sheetSize || '325x430')) || dTbl.sizes[0];
    const dTierIdx = (() => {
      const idx = DECAL_TIER_MAX.findIndex((m, i) => i < dTbl.tierCount && sheets <= m);
      return idx < 0 ? dTbl.tierCount - 1 : idx;
    })();
    const arr = hasLam ? dSize.lam : dSize.plain;
    let unit = arr[dTierIdx];
    // Nếu bậc cuối null (VD 3.001-5.000 khổ lớn Decal nhựa) thì lấy bậc gần nhất có giá
    if (unit === null || unit === undefined) {
      for (let i = dTierIdx - 1; i >= 0; i--) { if (arr[i] != null) { unit = arr[i]; break; } }
    }
    const dTierLbl = DECAL_TIER_LABELS[dTierIdx] || tierLabel;
    lines.push({
      group: 'In',
      name: `${dTbl.subtitle} ${dSize.label} ${hasLam ? '(In + cán màng)' : '(In không cán)'} — ${sheets} tờ × ${fmt(unit)} (bậc ${dTierLbl}, đã gồm giấy)`,
      cost: round(sheets * (unit || 0))
    });
  } else {
    // 1) Tiền in trên giấy (đơn giá theo khổ & bậc số lượng, 1 mặt; không cán / có cán)
    const printUnit = sheet.print[hasLam ? 'lam' : 'plain'][tierIdx];
    let printCost;
    if (impressions <= 5) {
      printCost = sheet.lot; // ≤5 tờ: tiền lô cố định
      lines.push({ group: 'In', name: `In ${impressions} lượt ${sheet.label} — tiền lô cố định`, cost: printCost });
    } else {
      printCost = impressions * printUnit;
      lines.push({ group: 'In', name: `In ${sides === 2 ? '2 mặt' : '1 mặt'}${hasLam ? ' + cán' : ''} (${sheets} tờ × ${sides} mặt = ${impressions} lượt × ${fmt(printUnit)}, bậc ${tierLabel})`, cost: round(printCost) });
    }
    if (hasLam && lamSides === 2) {
      lines.push({ group: 'Gia công', name: `Phụ phí cán 2 mặt (${sheets} tờ × ${fmt(sheet.lamSurcharge)})`, cost: round(sheets * sheet.lamSurcharge) });
    }

    // 2) Tiền giấy (tính riêng theo khổ & định lượng). Ưu tiên đơn giá cập nhật từ print_configs nếu có
    const configuredPaper = P(paperCode, null);
    const paperUnit = configuredPaper !== null
      ? configuredPaper
      : (sheet.paper[paperCode] ?? sheet.paper[DIG_PAPER_ALIAS[paperCode]] ?? sheet.paper.C150);
    lines.push({ group: 'Vật tư', name: `Giấy ${paperCode} (${sheets} tờ × ${fmt(paperUnit)})`, cost: round(sheets * paperUnit) });
  }

  // 3) Gia công
  const fin = Array.isArray(input.finishing) ? input.finishing : [];
  if (fin.includes('CORNER_ROUND')) lines.push({ group: 'Gia công', name: `Bo 4 góc (${totalPieces} con)`, cost: round(totalPieces * P('CORNER_ROUND', 150)) });
  if (fin.includes('DIE_CUT_DEMI')) {
    const demi = DEMI_TIERS.find(t => sheets <= t[0]) || DEMI_TIERS[DEMI_TIERS.length - 1];
    lines.push({ group: 'Gia công', name: `Bế demi (${sheets} tờ × ${fmt(demi[1])})`, cost: round(sheets * demi[1]) });
  }
  if (fin.includes('GLUE_BIND_A4') || fin.includes('GLUE_BIND_A5')) {
    const a4 = fin.includes('GLUE_BIND_A4');
    const tiers = a4 ? GLUE_A4 : GLUE_A5;
    const unit = (tiers.find(t => qty <= t[0]) || tiers[tiers.length - 1])[1];
    lines.push({ group: 'Gia công', name: `Ép keo nhiệt ${a4 ? 'A4' : 'A5'} (${qty} cuốn × ${fmt(unit)}, gồm in bìa 1 mặt + vô keo + cắt)`, cost: round(qty * unit) });
    if (a4 && qty <= 20) lines.push({ group: 'Thiết lập', name: 'Phí mở máy keo nhiệt', cost: 40000 });
    if (sides === 2) lines.push({ group: 'Gia công', name: `Bìa 2 mặt (${qty} × ${fmt(a4 ? 4000 : 2000)})`, cost: round(qty * (a4 ? 4000 : 2000)) });
  }
  if (fin.includes('STAPLE_SADDLE')) lines.push({ group: 'Gia công', name: `Bấm kim giữa (${qty} cuốn)`, cost: round(qty * P('STAPLE_SADDLE', 800)) });
  if (fin.includes('SPIRAL_BIND')) lines.push({ group: 'Gia công', name: `Đóng lò xo (${qty} cuốn)`, cost: round(qty * P('SPIRAL_BIND', 7000)) });
  if (fin.includes('FOLD')) lines.push({ group: 'Gia công', name: `Gấp (${totalPieces} tờ)`, cost: round(totalPieces * P('FOLD_DIGITAL', 100)) });

  return {
    lines,
    finalizeArgs: { minOrder: P('DIG_MIN_ORDER', 0), volumeDiscountPct: 0 },
    layout,
    metrics: [
      ['Kích thước thành phẩm', `${w} × ${h} mm`],
      ['Khổ in', `${sheet.label} (lề ${margin}mm, khoảng cách ${gap}mm)`],
      ['Số con / tờ', `${layout.ups} con (${layout.cols} × ${layout.rows}${layout.rotated ? ', xoay 90°' : ''})`],
      ['Tổng thành phẩm', `${totalPieces.toLocaleString('vi-VN')} con`],
      ['Số tờ in (tính giá NCC)', `${sheets.toLocaleString('vi-VN')} tờ`],
      ['Bậc đơn giá', `${tierLabel} tờ${impressions <= 5 ? ' (≤5 lượt: tiền lô cố định)' : ''}`]
    ],
    impositionNote: `${sheet.label}: ${layout.ups} con/tờ → ${sheets} tờ in theo bảng giá Ngọc Minh 2026.`,
    specs: `KTS, ${w}x${h}mm, giấy ${paperCode}, in ${sides === 1 ? '4/0' : '4/4'}, ${sheet.label}`
  };
}

// ==========================================================
// NHÓM 2 — IN OFFSET
// Cơ sở: khổ giấy, số con/tờ, số tờ in, số màu, số kẽm, hao hụt, giấy, gia công
// ==========================================================
function calcOffset(input, P) {
  const qty = Math.max(1, parseInt(input.quantity) || 1);
  const w = parseFloat(input.width) || 148;
  const h = parseFloat(input.height) || 210;
  const sheet = OFFSET_SHEETS[input.sheetSize] || OFFSET_SHEETS['430x650'];
  const colorsFront = Math.max(0, Math.min(6, parseInt(input.colorsFront ?? 4)));
  const colorsBack = Math.max(0, Math.min(6, parseInt(input.colorsBack ?? 4)));
  const workAndTurn = !!input.workAndTurn && colorsBack > 0; // trở nhíp: 1 bộ kẽm in 2 mặt
  // Giấy: hỗ trợ chọn mã giấy giống In Nhanh (C150, C300, F80, DECAL, I300...) hoặc nhóm giấy (COUCHE/FORT/IVORY)
  const rawPaper = String(input.paper || input.paperType || 'C150').toUpperCase();
  const gsmMatch = rawPaper.match(/(\d{2,3})/);
  const gsm = parseFloat(input.gsm) || (gsmMatch ? parseInt(gsmMatch[1]) : 150);
  const paperCategory = (rawPaper === 'FORT' || rawPaper.startsWith('F')) ? 'FORT'
    : ((rawPaper === 'IVORY' || rawPaper.startsWith('I') || rawPaper.startsWith('B') || rawPaper.startsWith('D')) ? 'IVORY' : 'COUCHE');
  const paperLabel = ['COUCHE', 'FORT', 'IVORY'].includes(rawPaper) ? `${rawPaper} ${gsm}gsm` : `${rawPaper} (${gsm}gsm)`;
  const margin = P('OFF_GRIPPER_MM', 5); // nhíp + lề
  const gap = P('OFF_GAP_MM', 0);         // tràn lề 3mm mỗi cạnh

  let layout = fitOnSheet(sheet.w, sheet.h, w, h, margin, gap);
  if (layout.ups < 1) throw new Error(`Kích thước ${w}x${h}mm vượt khổ tờ in ${sheet.label}.`);

  // Trở nhíp: mỗi tờ in chứa cả mặt trước + sau -> số bộ thành phẩm/tờ = ups/2
  const effectiveUps = workAndTurn ? Math.max(1, Math.floor(layout.ups / 2)) : layout.ups;
  const baseSheets = sheetsNeeded(qty, effectiveUps);
  const totalColors = workAndTurn ? Math.max(colorsFront, colorsBack) : colorsFront + colorsBack;
  const plates = totalColors;

  // Hao hụt theo khổ, số màu, quy trình
  const wastePerColor = P('OFF_WASTE_PER_COLOR', 50); // tờ canh màu / màu
  const wastePct = P('OFF_WASTE_PCT', 3);
  const finishingWaste = (input.lamination && input.lamination !== 'NONE') || (input.finishing || []).length ? 1 : 0;
  const wasteSheets = Math.ceil(totalColors * wastePerColor + baseSheets * (wastePct + finishingWaste) / 100);
  const totalSheets = baseSheets + wasteSheets;

  // Giấy: tính theo kg = m² × gsm / 1000 (hoặc theo tờ nếu là Decal)
  const sheetM2 = areaM2(sheet.w, sheet.h);
  const sheetKg = sheetM2 * gsm / 1000;
  const isDecalOff = rawPaper.includes('DECAL');
  const paperKgPrice = P(`OFF_PAPER_KG_${paperCategory}`, paperCategory === 'FORT' ? 24000 : 26000);
  const paperCost = isDecalOff
    ? round(totalSheets * P(rawPaper, P('DECAL', 2000)) * (sheetM2 / areaM2(320, 430)))
    : round(totalSheets * sheetKg * paperKgPrice);

  // Kẽm
  const plateUnit = sheet.w * sheet.h > 450 * 650 ? P('OFF_PLATE_LARGE', 180000) : P('OFF_PLATE', 120000);
  const plateCost = plates * plateUnit;

  // Công in: tính theo 1.000 lượt/màu, tối thiểu 1.000 lượt
  const impressionsPerColor = workAndTurn ? totalSheets * 2 : totalSheets;
  const runThousands = Math.max(1, Math.ceil(impressionsPerColor / 1000));
  const runUnit = P('OFF_RUN_PER_1000_COLOR', 60000);
  const printCost = runThousands * runUnit * totalColors;

  const lines = [];
  lines.push({ group: 'Vật tư', name: isDecalOff
    ? `Giấy ${paperLabel} (${totalSheets} tờ khổ ${sheet.label})`
    : `Giấy ${paperLabel} (${totalSheets} tờ × ${sheetKg.toFixed(3)}kg × ${fmt(paperKgPrice)}/kg)`, cost: paperCost });
  lines.push({ group: 'Thiết lập', name: `Kẽm ${plates} tấm × ${fmt(plateUnit)}`, cost: plateCost });
  lines.push({ group: 'Thiết lập', name: 'Bình bản, ra phim/CTP', cost: P('OFF_IMPOSE', 50000) });
  lines.push({ group: 'In', name: `Công in ${totalColors} màu × ${runThousands}.000 lượt × ${fmt(runUnit)}`, cost: round(printCost) });

  const lam = input.lamination || 'NONE';
  if (lam !== 'NONE') {
    const lamSides = lam.endsWith('_1S') ? 1 : 2;
    const perM2 = lam.startsWith('MATTE') ? P('OFF_LAM_MATTE_M2', 1800) : P('OFF_LAM_GLOSS_M2', 1500);
    const lamSheets = baseSheets + Math.ceil(baseSheets * 0.01);
    lines.push({ group: 'Gia công', name: `Cán màng ${lam.startsWith('MATTE') ? 'mờ' : 'bóng'} ${lamSides} mặt (${round(lamSheets * sheetM2 * lamSides)} m²)`, cost: Math.max(P('OFF_LAM_MIN', 100000), round(lamSheets * sheetM2 * lamSides * perM2)) });
  }
  const fin = Array.isArray(input.finishing) ? input.finishing : [];
  lines.push({ group: 'Gia công', name: 'Xén thành phẩm', cost: Math.max(P('OFF_CUT_MIN', 30000), round(baseSheets * P('OFF_CUT_PER_SHEET', 30))) });
  appendOffsetFinishings(lines, fin, { qty, baseSheets, hasBackCover: colorsBack > 0, P });

  const colorLabel = `${colorsFront}/${colorsBack}${workAndTurn ? ' (trở nhíp)' : ''}`;
  return {
    lines,
    finalizeArgs: { minOrder: P('OFF_MIN_ORDER', 1000000) },
    offsetMode: 'formula',
    layout,
    metrics: [
      ['Kích thước thành phẩm', `${w} × ${h} mm`],
      ['Tờ in', `${sheet.label} — ${sheet.parentPerSheet} tờ in/tờ giấy ${sheet.parent}`],
      ['Số con / tờ', `${layout.ups} con (${layout.cols} × ${layout.rows}${layout.rotated ? ', xoay 90°' : ''})${workAndTurn ? ` → ${effectiveUps} bộ/tờ` : ''}`],
      ['Số màu', colorLabel],
      ['Số kẽm', `${plates} tấm`],
      ['Số tờ cần in', `${baseSheets.toLocaleString('vi-VN')} tờ`],
      ['Hao hụt', `${wasteSheets.toLocaleString('vi-VN')} tờ (${wastePerColor} tờ/màu + ${wastePct + finishingWaste}%)`],
      ['Số tờ sản xuất', `${totalSheets.toLocaleString('vi-VN')} tờ ≈ ${Math.ceil(totalSheets / sheet.parentPerSheet)} tờ ${sheet.parent}`],
      ['Giấy tiêu hao', `${(totalSheets * sheetKg).toFixed(1)} kg`]
    ],
    impositionNote: `Offset ${sheet.label}: ${layout.ups} con/tờ, in ${colorLabel}, ${plates} kẽm → ${baseSheets} tờ + ${wasteSheets} hao = ${totalSheets} tờ.`,
    specs: `Offset, ${w}x${h}mm, giấy ${paperLabel}, in ${colorLabel}, tờ in ${sheet.label}`
  };
}

// ==========================================================
// NHÓM 3 — IN QUẢNG CÁO
// Cơ sở: diện tích m², khổ cuộn, chiều dài vật liệu, mực, cán màng, bế, khoen, khung, lắp đặt
// ==========================================================
function calcLargeFormat(input, P) {
  const qty = Math.max(1, parseInt(input.quantity) || 1);
  const w = parseFloat(input.width) || 1000; // mm
  const h = parseFloat(input.height) || 2000;
  const mat = LF_MATERIALS[input.material] || LF_MATERIALS.HIFLEX;
  const matCode = input.material && LF_MATERIALS[input.material] ? input.material : 'HIFLEX';
  const pricePerM2 = P(mat.code, mat.cost); // vật liệu + mực in / m²
  const edge = P('LF_EDGE_MM', 0);          // biên chừa (dán biên/đóng khoen)
  const pw = w + 2 * edge, ph = h + 2 * edge;

  // Chọn khổ cuộn tối ưu: ít hao phí vật liệu nhất
  let best = null;
  for (const roll of mat.rolls) {
    for (const rotated of [false, true]) {
      const across = rotated ? ph : pw;  // chiều nằm ngang khổ cuộn
      const along = rotated ? pw : ph;
      const perRow = Math.floor(roll / across);
      if (perRow < 1) continue;
      const rowsNeeded = Math.ceil(qty / perRow);
      const lengthMm = rowsNeeded * along;
      const usedM2 = areaM2(roll, lengthMm);
      if (!best || usedM2 < best.usedM2) best = { roll, rotated, perRow, rowsNeeded, lengthMm, usedM2 };
    }
  }
  let tiled = false;
  if (!best) {
    // Quá khổ cuộn lớn nhất -> nối tấm
    const roll = Math.max(...mat.rolls);
    const short = Math.min(pw, ph), long = Math.max(pw, ph);
    const strips = Math.ceil(short / (roll - 30)); // chồng mí 30mm
    const lengthMm = strips * long * qty;
    best = { roll, rotated: pw < ph, perRow: 1, rowsNeeded: strips * qty, lengthMm, usedM2: areaM2(roll, lengthMm), strips };
    tiled = true;
  }

  const itemM2 = areaM2(w, h);
  const minBill = P('LF_MIN_M2_PER_PCS', 0.5); // diện tích tính tiền tối thiểu / sản phẩm
  const billM2Per = Math.max(itemM2, minBill);
  const billM2 = billM2Per * qty;
  const wasteM2 = Math.max(0, best.usedM2 - itemM2 * qty);

  // Đơn giá theo bậc m² của xưởng (<100m², 100->200m², >200m²) cho Decal & PP
  let effectiveM2Cost = pricePerM2;
  let tierNote = '';
  if (Array.isArray(mat.tiers) && mat.tiers.length) {
    const baseCfg = P(mat.code, mat.cost);
    const delta = baseCfg - mat.cost; // giữ chênh lệch nếu Admin tự chỉnh giá bảng riêng
    if (billM2 > 200) { effectiveM2Cost = mat.tiers[2][1] + delta; tierNote = ' (>200m²)'; }
    else if (billM2 >= 100) { effectiveM2Cost = mat.tiers[1][1] + delta; tierNote = ' (100–200m²)'; }
    else { effectiveM2Cost = mat.tiers[0][1] + delta; tierNote = ' (<100m²)'; }
  }

  const lines = [];
  lines.push({ group: 'Vật tư', name: `${mat.name}${tierNote} (${billM2.toFixed(2)} m² × ${fmt(effectiveM2Cost)})`, cost: round(billM2 * effectiveM2Cost) });
  const wasteCostRate = P('LF_WASTE_COST_RATE', 0) / 100;
  if (wasteCostRate > 0 && wasteM2 > 0.01) lines.push({ group: 'Vật tư', name: `Hao hụt khổ cuộn (${wasteM2.toFixed(2)} m²)`, cost: round(wasteM2 * effectiveM2Cost * wasteCostRate) });
  const setupFee = P('LF_SETUP', 0);
  if (setupFee > 0) lines.push({ group: 'Thiết lập', name: 'Căn chỉnh file, khởi động máy', cost: setupFee });

  const fin = Array.isArray(input.finishing) ? input.finishing : [];
  // PP & Decal trong cán sữa đã bao gồm cán màng trong đơn giá xưởng -> không tính trùng
  if (fin.includes('LAMINATE') && !mat.includesLamination) {
    lines.push({ group: 'Gia công', name: `Cán màng bóng/mờ (${billM2.toFixed(2)} m² × ${fmt(P('LF_LAMINATE_M2', 10000))})`, cost: round(billM2 * P('LF_LAMINATE_M2', 10000)) });
  }
  if (fin.includes('MOUNT_FOAM')) lines.push({ group: 'Gia công', name: `Bồi Format/Fomex (${(itemM2 * qty).toFixed(2)} m²)`, cost: round(itemM2 * qty * P('LF_MOUNT_M2', 120000)) });
  if (fin.includes('CONTOUR_CUT')) {
    const perim = 2 * (w + h) / 1000;
    lines.push({ group: 'Gia công', name: `Cắt bế theo viền (${(perim * qty).toFixed(1)} m)`, cost: Math.max(30000, round(perim * qty * P('LF_CUT_PER_M', 3000))) });
  }
  // Bạt Hiflex: có gia công đóng khoen, dán biên, dán xỏ cây cộng thêm 5.000đ/m² theo bảng giá xưởng
  if (mat.isHiflex && (fin.includes('EYELET') || fin.includes('HEM'))) {
    const hiflexFinM2 = P('LF_HIFLEX_FIN_M2', 5000);
    lines.push({ group: 'Gia công', name: `Gia công Hiflex: đóng khoen / dán biên / xỏ cây (${billM2.toFixed(2)} m² × ${fmt(hiflexFinM2)})`, cost: round(billM2 * hiflexFinM2) });
  } else {
    if (fin.includes('EYELET')) {
      const spacing = P('LF_EYELET_SPACING_MM', 500);
      const perPcs = Math.max(4, 2 * (Math.ceil(w / spacing) + Math.ceil(h / spacing)));
      lines.push({ group: 'Gia công', name: `Đóng khoen (${perPcs} khoen/tấm × ${qty})`, cost: round(perPcs * qty * P('LF_EYELET', 1500)) });
    }
    if (fin.includes('HEM')) {
      const perim = 2 * (w + h) / 1000;
      lines.push({ group: 'Gia công', name: `Dán/may biên (${(perim * qty).toFixed(1)} m)`, cost: round(perim * qty * P('LF_HEM_PER_M', 4000)) });
    }
  }
  if (fin.includes('STANDEE')) lines.push({ group: 'Khung', name: `Chân standee (${qty} bộ)`, cost: qty * P('LF_STANDEE_FRAME', 120000) });
  if (fin.includes('FRAME')) {
    const perim = 2 * (w + h) / 1000;
    lines.push({ group: 'Khung', name: `Khung sắt/nhôm (${(perim * qty).toFixed(1)} m)`, cost: round(perim * qty * P('LF_FRAME_PER_M', 80000)) });
  }
  if (fin.includes('LIGHTBOX')) lines.push({ group: 'Khung', name: `Hộp đèn (${(itemM2 * qty).toFixed(2)} m²)`, cost: round(itemM2 * qty * P('LF_LIGHTBOX_M2', 1200000)) });
  if (fin.includes('INSTALL')) lines.push({ group: 'Lắp đặt', name: 'Vận chuyển & lắp đặt', cost: Math.max(P('LF_INSTALL_MIN', 300000), round(itemM2 * qty * P('LF_INSTALL_M2', 50000))) });

  const layout = {
    type: 'roll', roll: best.roll, perRow: best.perRow, rowsNeeded: best.rowsNeeded,
    itemW: best.rotated ? ph : pw, itemH: best.rotated ? pw : ph, lengthMm: best.lengthMm, tiled
  };
  return {
    lines,
    finalizeArgs: { minOrder: P('LF_MIN_ORDER', 100000), volumeDiscountPct: 0 },
    layout,
    metrics: [
      ['Kích thước thành phẩm', `${w} × ${h} mm (${itemM2.toFixed(3)} m²/tấm)`],
      ['Diện tích tính tiền', `${billM2.toFixed(2)} m²${itemM2 < minBill ? ` (tối thiểu ${minBill} m²/tấm)` : ''}`],
      ['Khổ cuộn chọn', `${best.roll} mm${tiled ? ` — nối ${best.strips} tấm` : ''}`],
      ['Sơ đồ ghép', `${best.perRow} tấm/hàng × ${best.rowsNeeded} hàng${best.rotated ? ' (xoay 90°)' : ''}`],
      ['Chiều dài vật liệu', `${(best.lengthMm / 1000).toFixed(2)} m`],
      ['Vật liệu tiêu hao', `${best.usedM2.toFixed(2)} m² (hao ${wasteM2.toFixed(2)} m²)`],
      ['Bậc diện tích xưởng', tierNote ? `Đã áp giá bậc${tierNote}` : 'Chuẩn bảng giá xưởng']
    ],
    impositionNote: `${mat.name} khổ cuộn ${best.roll}mm: ${best.perRow} tấm/hàng, dài ${(best.lengthMm / 1000).toFixed(2)}m, tính tiền ${billM2.toFixed(2)} m².`,
    specs: `${mat.name}, ${w}x${h}mm, ${billM2.toFixed(2)} m², khổ cuộn ${best.roll}mm`,
    material: matCode
  };
}

function fmt(n) { return `${Math.round(n).toLocaleString('vi-VN')}đ`; }

// ==========================================================
// NHÓM 4 — IN TÀI LIỆU & ĐÓNG LÒ XO XOẮN (DOCUMENT & SPIRAL BINDING ENGINE)
// BẢNG GIÁ NHÀ CUNG CẤP:
// - BÌA CỨNG + ĐÓNG LOXO + ĐÓNG KÍNH (A4): 20.000đ
// - BÌA CỨNG + ĐÓNG LOXO (A4): 16.000đ
// - BÌA CỨNG + ĐÓNG LOXO (A5): 12.000đ
// - BÌA MỀM + ĐÓNG LOXO (A4): 10.000đ (có kính: 14.000đ)
// - BÌA MỀM + ĐÓNG LOXO (A5): 8.500đ (có kính: 11.500đ)
// * Tất cả giá lò xo trên tầm 80-100 tờ trở lại. Nếu trên 100 tờ (ruột dày): +3.000đ tiền lò xo cỡ lớn.
// * In thêm bìa mặt sau: +2.000đ (bìa trước mặc định đã gồm in trong gói bìa cứng).
// * Giá in trắng đen giấy F80 (ruột):
//   + A4 2 mặt: 350đ/tờ (in 1 mặt: 250đ/tờ)
//   + A5 2 mặt: 200đ/tờ (in 1 mặt: 225đ/tờ)
//   + A3 2 mặt: 700đ/tờ (in 1 mặt: 500đ/tờ)
// ==========================================================

function calcDocumentSpiral(input, P) {
  const qty = Math.max(1, parseInt(input.quantity || input.so_luong_cuon) || 1);
  const size = (input.size || input.kho_thanh_pham || 'A5').toUpperCase(); // A5, A4, A3

  // 1. Quy cách ruột
  const ruot = input.ruot || input.quy_cach_ruot || {};
  const pages = Math.max(1, parseInt(ruot.pages || ruot.so_trang) || 1);
  const ruotPrint = (ruot.printMode || ruot.che_do_in || '2 mặt Trắng Đen').toLowerCase();
  const isColorRuot = ruotPrint.includes('màu');
  const ruotSides = (ruotPrint.includes('2 mặt') || ruotPrint.includes('hai mặt')) ? 2 : 1;
  const paperGsm = ruot.paper || 'F80';

  // Số tờ giấy ruột = số trang / số mặt (làm tròn lên)
  const sheetsPerBook = ruotSides === 2 ? Math.ceil(pages / 2) : pages;

  // Đơn giá ruột theo bảng giá NCC:
  // A4 F80 2 mặt = 350đ/tờ, 1 mặt = 250đ/tờ
  // A5 F80 2 mặt = 200đ/tờ, 1 mặt = 225đ/tờ
  let sheetPrice;
  if (!isColorRuot) {
    if (size === 'A5') {
      sheetPrice = ruotSides === 2 
        ? P('DOC_RUOT_A5_BW_2S', 200) 
        : P('DOC_RUOT_A5_BW_1S', 225);
    } else if (size === 'A3') {
      sheetPrice = ruotSides === 2 ? 700 : 500;
    } else { // Mặc định A4
      sheetPrice = ruotSides === 2 
        ? P('DOC_RUOT_A4_BW_2S', 350) 
        : P('DOC_RUOT_A4_BW_1S', 250);
    }
  } else {
    // Ruột in màu KTS
    if (size === 'A5') sheetPrice = ruotSides === 2 ? 1500 : 1000;
    else if (size === 'A3') sheetPrice = ruotSides === 2 ? 5000 : 3500;
    else sheetPrice = ruotSides === 2 ? 2800 : 1800; // A4
  }

  const ruotCostPerBook = sheetsPerBook * sheetPrice;
  const totalRuotCost = ruotCostPerBook * qty;

  // 2. Quy cách Bìa & Đóng Lò Xo theo bảng giá nhà cung cấp
  const front = input.front || input.quy_cach_bia_truoc || {};
  const frontPaper = (front.paper || front.loai_giay || 'Bìa cứng').toLowerCase();
  const isHardCover = frontPaper.includes('cứng') || frontPaper.includes('bồi') || frontPaper.includes('carton') || frontPaper.includes('ivory 300') || frontPaper.includes('300gsm');

  // Đóng mica / kính trong
  const hasGlass = input.hasGlass ?? (
    input.finishing?.includes('GLASS') ||
    input.quy_cach_dong_cuon?.includes('kính') ||
    input.quy_cach_dong_cuon?.includes('mica') ||
    (input.binding && input.binding.includes('GLASS'))
  );

  // Phụ thu lò xo nếu ruột dày trên 100 tờ: +3.000đ (hoặc cấu hình DOC_SPIRAL_SURCHARGE_THICK)
  const isThick = sheetsPerBook > 100;
  const thickSpiralSurcharge = isThick ? P('DOC_SPIRAL_SURCHARGE_THICK', 3000) : 0;

  // Giá combo [Bìa + Đóng lò xo + Kính] theo khổ A4 / A5
  let baseCoverBindingCost = 0;
  let coverBindingLabel = '';

  if (size === 'A4') {
    if (isHardCover) {
      if (hasGlass) {
        baseCoverBindingCost = P('DOC_A4_HARD_SPIRAL_GLASS', 20000); // BÌA CỨNG + ĐÓNG LOXO + ĐÓNG KÍNH (A4): 20.000đ
        coverBindingLabel = 'Bìa cứng + Đóng lò xo + Đóng kính A4';
      } else {
        baseCoverBindingCost = P('DOC_A4_HARD_SPIRAL', 16000); // BÌA CỨNG + ĐÓNG LOXO (A4): 16.000đ
        coverBindingLabel = 'Bìa cứng + Đóng lò xo A4';
      }
    } else {
      // Bìa mềm A4
      baseCoverBindingCost = hasGlass 
        ? P('DOC_A4_SOFT_SPIRAL_GLASS', 14000) 
        : P('DOC_A4_SOFT_SPIRAL', 10000);
      coverBindingLabel = hasGlass ? 'Bìa mềm + Đóng lò xo + Đóng kính A4' : 'Bìa mềm + Đóng lò xo A4';
    }
  } else if (size === 'A3') {
    baseCoverBindingCost = (isHardCover ? 28000 : 20000) + (hasGlass ? 6000 : 0);
    coverBindingLabel = `${isHardCover ? 'Bìa cứng' : 'Bìa mềm'} + Đóng lò xo A3${hasGlass ? ' + Kính' : ''}`;
  } else {
    // Mặc định A5
    if (isHardCover) {
      baseCoverBindingCost = hasGlass 
        ? 15000 
        : P('DOC_A5_HARD_SPIRAL', 12000); // BÌA CỨNG + ĐÓNG LOXO (A5): 12.000đ
      coverBindingLabel = hasGlass ? 'Bìa cứng + Đóng lò xo + Đóng kính A5' : 'Bìa cứng + Đóng lò xo A5';
    } else {
      // Bìa mềm A5
      baseCoverBindingCost = hasGlass 
        ? P('DOC_A5_SOFT_SPIRAL_GLASS', 11500) 
        : P('DOC_A5_SOFT_SPIRAL', 8500);
      coverBindingLabel = hasGlass ? 'Bìa mềm + Đóng lò xo + Đóng kính A5' : 'Bìa mềm + Đóng lò xo A5';
    }
  }

  // 3. In thêm bìa mặt sau: +2.000đ (nếu có yêu cầu in bìa sau)
  const back = input.back || input.quy_cach_bia_sau || {};
  const backPrint = (back.printMode || back.che_do_in || '').toLowerCase();
  const hasBackPrint = (backPrint.includes('thêm') || backPrint.includes('màu') || backPrint.includes('đen') || backPrint.includes('trắng')) && !backPrint.includes('không in') && !backPrint.includes('trơn');
  const backPrintSurcharge = hasBackPrint ? P('DOC_BACK_COVER_PRINT', 2000) : 0; // IN THÊM BÌA MẶT SAU + 2.000Đ

  // Đơn vị thành tiền từng phần cho 1 cuốn
  const coverBindingCostPerBook = baseCoverBindingCost + thickSpiralSurcharge + backPrintSurcharge;
  const unitCost = ruotCostPerBook + coverBindingCostPerBook;
  const totalCost = unitCost * qty;

  const lines = [
    {
      group: 'Gia công & Bìa',
      name: `${coverBindingLabel} (${fmt(baseCoverBindingCost)}/cuốn)`,
      cost: round(baseCoverBindingCost * qty)
    }
  ];

  if (isThick) {
    lines.push({
      group: 'Gia công',
      name: `Phụ thu lò xo ruột dày (${sheetsPerBook} tờ > 100 tờ: +3.000đ/cuốn)`,
      cost: round(thickSpiralSurcharge * qty)
    });
  }

  if (hasBackPrint) {
    lines.push({
      group: 'Bìa',
      name: `In thêm bìa mặt sau (+2.000đ/cuốn)`,
      cost: round(backPrintSurcharge * qty)
    });
  }

  lines.push({
    group: 'Ruột',
    name: `Ruột giấy ${paperGsm} ${size} (${pages} trang = ${sheetsPerBook} tờ ${ruotPrint}, ${fmt(sheetPrice)}/tờ)`,
    cost: round(totalRuotCost)
  });

  const layout = {
    type: 'sheet',
    sheetW: size === 'A5' ? 148 : (size === 'A3' ? 297 : 210),
    sheetH: size === 'A5' ? 210 : (size === 'A3' ? 420 : 297),
    cols: 1, rows: 1, ups: 1, margin: 5, gap: 0,
    itemW: size === 'A5' ? 148 : (size === 'A3' ? 297 : 210),
    itemH: size === 'A5' ? 210 : (size === 'A3' ? 420 : 297)
  };

  const ruotSummary = `${pages} trang (${sheetsPerBook} tờ ${ruotPrint}, giấy ${paperGsm})`;
  const specs = `Tài liệu ${size}, ${coverBindingLabel}${isThick ? ' (lò xo lớn >100 tờ)' : ''}${hasBackPrint ? ' + In bìa sau' : ''}, ruột: ${ruotSummary}`;

  return {
    lines,
    layout,
    finalizeArgs: { minOrder: 0, volumeDiscountPct: 0 },
    metrics: [
      ['Khổ thành phẩm', size],
      ['Số lượng cuốn', `${qty.toLocaleString('vi-VN')} cuốn`],
      ['Ruột sách', `${pages} trang (${sheetsPerBook} tờ ${paperGsm}, ${ruotPrint})`],
      ['Giá in ruột', `${fmt(sheetPrice)} / tờ (${fmt(ruotCostPerBook)} / cuốn)`],
      ['Gói bìa & Lò xo', `${fmt(baseCoverBindingCost)} / cuốn (${coverBindingLabel})`],
      ['Phụ thu lò xo >100 tờ', isThick ? `+3.000đ / cuốn` : '0đ (dưới 100 tờ)'],
      ['In bìa mặt sau', hasBackPrint ? `+2.000đ / cuốn` : 'Không in (0đ)'],
      ['Đơn giá vốn NCC', `${fmt(unitCost)} / cuốn`],
      ['Đơn vị tính', 'cuốn']
    ],
    impositionNote: `Tài liệu đóng lò xo ${size}: ${coverBindingLabel}, ruột ${sheetsPerBook} tờ (${pages} trang ${ruotPrint}), NCC: ${fmt(unitCost)}/cuốn.`,
    specs
  };
}

const GROUP_LABEL = { DIGITAL: 'In nhanh kỹ thuật số', OFFSET: 'In offset', LARGE_FORMAT: 'In quảng cáo', DOCUMENT_SPIRAL: 'Tài liệu & Đóng lò xo' };

function calculatePrice(db, input) {
  // Tự động lấy bảng giá riêng của khách hàng nếu có (khách không gán thì dùng bảng giá mặc định)
  let resolvedPL = null;
  try {
    let targetPlId = input.price_list_id || input.priceListId || null;
    const custId = input.customer_id || input.customerId || null;
    if (!targetPlId && custId) {
      const cRow = db.prepare('SELECT price_list_id FROM customers WHERE id = ?').get(custId);
      if (cRow && cRow.price_list_id) targetPlId = cRow.price_list_id;
    }
    if (targetPlId && targetPlId !== 'DEFAULT') {
      resolvedPL = db.prepare('SELECT id, code, name, default_margin_pct FROM price_lists WHERE id = ? AND is_active = 1').get(targetPlId) || null;
    }
  } catch (e) { /* fallback mặc định */ }

  const P = buildPriceLookup(db, resolvedPL?.id || null);
  const group = GROUP_LABEL[input.group] ? input.group : 'DIGITAL';
  const qty = Math.max(1, parseInt(input.quantity || input.so_luong_cuon) || 1);
  
  const r = group === 'DOCUMENT_SPIRAL' 
    ? calcDocumentSpiral(input, P) 
    : (group === 'OFFSET' 
      ? (OFFSET_PRICE_TABLES[input.offsetProduct] ? calcOffsetTable(input, P) : calcOffset(input, P)) 
      : (group === 'LARGE_FORMAT' ? calcLargeFormat(input, P) : calcDigital(input, P)));

  const defaultMargin = (resolvedPL && resolvedPL.default_margin_pct !== null && resolvedPL.default_margin_pct !== undefined)
    ? Number(resolvedPL.default_margin_pct)
    : 40;

  // Xác định hạng mục để áp dụng Mức Lời (Margin %) riêng từng hạng mục nếu Admin đã cấu hình
  let marginItemKey = 'DIGITAL_PAPER';
  if (group === 'DOCUMENT_SPIRAL') marginItemKey = 'DOCUMENT_SPIRAL';
  else if (group === 'LARGE_FORMAT') marginItemKey = 'LARGE_FORMAT';
  else if (group === 'OFFSET') marginItemKey = (input.offsetProduct && OFFSET_PRICE_TABLES[input.offsetProduct]) ? `OFFSET_${input.offsetProduct}` : 'OFFSET_CUSTOM';
  else if (String(input.paper || '').toUpperCase().includes('DECAL')) marginItemKey = 'DIGITAL_DECAL';

  let itemMargin = defaultMargin;
  try {
    const defRow = db.prepare("SELECT margin_pct FROM price_list_margins WHERE price_list_id = 'DEFAULT' AND item_key = ?").get(marginItemKey);
    if (defRow && defRow.margin_pct !== null && defRow.margin_pct !== undefined) itemMargin = Number(defRow.margin_pct);
    if (resolvedPL?.id) {
      const plRow = db.prepare('SELECT margin_pct FROM price_list_margins WHERE price_list_id = ? AND item_key = ?').get(resolvedPL.id, marginItemKey);
      if (plRow && plRow.margin_pct !== null && plRow.margin_pct !== undefined) itemMargin = Number(plRow.margin_pct);
    }
  } catch (e) { /* bảng chưa khởi tạo -> dùng defaultMargin */ }

  const hasExplicitMargin = input.marginPercent !== undefined && input.marginPercent !== null && input.marginPercent !== '';
  const appliedMarginPct = hasExplicitMargin ? Number(input.marginPercent) : itemMargin;

  const hasExplicitOverhead = input.overheadPercent !== undefined && input.overheadPercent !== null && input.overheadPercent !== '';
  const defaultOverheadPct = P('OVERHEAD_PCT', 0);
  const appliedOverheadInput = hasExplicitOverhead ? Number(input.overheadPercent) : defaultOverheadPct;

  const fin = finalize({
    lines: r.lines,
    quantity: qty,
    overheadPercent: appliedOverheadInput,
    marginPercent: appliedMarginPct,
    ...r.finalizeArgs
  });

  return {
    group,
    groupLabel: GROUP_LABEL[group],
    productName: input.productName || input.ten_san_pham || GROUP_LABEL[group],
    quantity: qty,
    baseUnit: input.unit || (group === 'DOCUMENT_SPIRAL' ? 'cuốn' : (group === 'LARGE_FORMAT' ? 'tấm' : 'tờ')),
    priceList: resolvedPL ? { id: resolvedPL.id, code: resolvedPL.code, name: resolvedPL.name } : { id: 'DEFAULT', code: 'DEFAULT', name: 'Bảng giá mặc định' },
    marginItemKey,
    appliedMarginPct,
    offsetMode: r.offsetMode || null,
    lines: r.lines,
    metrics: r.metrics.map(([label, value]) => ({ label, value })),
    layout: r.layout,
    impositionNote: r.impositionNote,
    specs: r.specs,
    billedQty: r.billedQty || qty,
    ...fin
  };
}

// ==========================================================
// NGUỒN CHÂN LÝ DUY NHẤT: TỰ ĐỘNG NHẬN DIỆN BẢNG GIÁ OFFSET & SO SÁNH KTS vs OFFSET
// Dùng chung cho: Tab Tính Giá ERP, Bảng 3 mốc SL, Cổng Portal, và AI CSKH
// ==========================================================
function mapOffsetCoucheVariant(paper) {
  const u = String(paper || 'C150').toUpperCase();
  if (u === 'C100' || u === 'C115') return 'C100';
  if (u === 'C200' || u === 'C250') return 'C200';
  if (u === 'C300') return 'C300';
  return 'C150';
}

function detectOffsetTableMatch(input = {}) {
  // 1. Nếu người gọi đã chỉ định rõ bảng Offset
  if (input.offsetProduct && OFFSET_PRICE_TABLES[input.offsetProduct]) {
    return {
      offsetProduct: input.offsetProduct,
      offsetVariant: input.offsetVariant || undefined,
      unit: input.unit || OFFSET_PRICE_TABLES[input.offsetProduct].unit
    };
  }

  const w = parseFloat(input.width) || 0;
  const h = parseFloat(input.height) || 0;
  const hasDims = w > 0 && h > 0;
  const minD = Math.min(w, h);
  const maxD = Math.max(w, h);
  const card = String(input.card || input.portal_card || '').toLowerCase();
  const ref = `${input.productName || ''} ${input.ten_san_pham || ''} ${input.specs || ''}`.toLowerCase();
  const paper = input.paper || 'C150';

  const isNamecardDims = hasDims && minD >= 50 && minD <= 58 && maxD >= 85 && maxD <= 95;
  const isA5Dims = hasDims && minD >= 140 && minD <= 155 && maxD >= 200 && maxD <= 215;
  const isA4Dims = hasDims && minD >= 200 && minD <= 215 && maxD >= 290 && maxD <= 305;

  // 2. Các sản phẩm Offset ghép bài theo tên/loại đặc thù
  if (card === 'folder' || /folder|bìa hồ sơ|bìa kẹp/.test(ref)) {
    return { offsetProduct: 'FOLDER', offsetVariant: Number(input.printSides) === 1 ? '1S_1P' : '2S_1P', unit: 'cái' };
  }
  if (card === 'catalogue' || /catalogue|catalog|profile/.test(ref)) {
    const pm = ref.match(/(\d{1,2})\s*trang/);
    const pages = pm ? parseInt(pm[1], 10) : 16;
    const allowed = [8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52];
    const nearest = allowed.find(p => p >= pages) || 16;
    return { offsetProduct: 'CATALOGUE', offsetVariant: `P${nearest}`, unit: 'cuốn' };
  }
  if (card === 'voucher' || /voucher|phiếu quà tặng|phiếu giảm giá/.test(ref)) {
    return { offsetProduct: 'VOUCHER', offsetVariant: '5.4x18.2cm', unit: 'cái' };
  }
  if (card === 'tag' || /tag treo|thẻ bài|nhãn treo/.test(ref)) {
    return { offsetProduct: 'TAG', offsetVariant: '45x45mm', unit: 'cái' };
  }
  if (card === 'red_envelope' || /lì xì|li xi/.test(ref)) {
    const hasLam = input.lamination && input.lamination !== 'NONE';
    return { offsetProduct: 'RED_ENVELOPE', offsetVariant: hasLam ? 'LAM' : 'NO_LAM', unit: 'cái' };
  }

  // 3. Namecard / Tờ rơi A5 / Tờ rơi A4:
  //    Chỉ ăn bảng giá ghép bài khi kích thước khớp chuẩn (hoặc chưa nhập kích thước).
  //    Nếu khách đã tự sửa kích thước lệch chuẩn (VD 100x200mm) -> KHÔNG áp nhầm bảng A5!
  if (isNamecardDims || (!hasDims && (card === 'namecard' || /namecard|danh thiếp|card visit/.test(ref)))) {
    return { offsetProduct: 'NAMECARD', offsetVariant: 'C300', unit: 'hộp' };
  }
  if (isA5Dims || (!hasDims && (card === 'flyer_a5' || /\ba5\b/.test(ref)))) {
    return { offsetProduct: 'FLYER_A5', offsetVariant: mapOffsetCoucheVariant(paper), unit: 'tờ' };
  }
  if (isA4Dims || (!hasDims && (card === 'flyer_a4' || /\ba4\b/.test(ref)))) {
    return { offsetProduct: 'FLYER_A4', offsetVariant: mapOffsetCoucheVariant(paper), unit: 'tờ' };
  }

  return null;
}

function calculateOptimalPrice(db, input = {}) {
  const baseGroup = input.group || 'DIGITAL';
  const isRush = !!(input.is_rush || input.isRush);
  const isDecal = String(input.paper || '').toUpperCase().includes('DECAL');

  // Quảng cáo, Tài liệu đóng lò xo, Decal -> tính trực tiếp
  if (baseGroup === 'LARGE_FORMAT' || baseGroup === 'DOCUMENT_SPIRAL' || isDecal) {
    return calculatePrice(db, input);
  }
  // Lấy gấp -> chỉ dùng In Nhanh KTS
  if (isRush) {
    return calculatePrice(db, { ...input, group: 'DIGITAL', offsetProduct: null, offsetVariant: null });
  }
  // Nếu chủ động tắt autoCompare (VD đang ở chế độ chuyên sâu chọn đích danh Offset/KTS)
  if (input.autoCompare === false) {
    return calculatePrice(db, input);
  }

  // Giao tiêu chuẩn: tính song song In Nhanh KTS và In Offset (tự bắt bảng ghép bài nếu khớp) -> chọn phương án rẻ hơn
  let calcDigital = null;
  try {
    calcDigital = calculatePrice(db, {
      ...input,
      group: 'DIGITAL',
      offsetProduct: null,
      offsetVariant: null
    });
  } catch (_) { /* kích thước có thể vượt khổ KTS */ }

  let calcOffset = null;
  try {
    const match = detectOffsetTableMatch(input);
    const sides = Number(input.printSides) === 1 ? 1 : 2;
    const offsetInput = match
      ? {
          ...input,
          group: 'OFFSET',
          offsetProduct: match.offsetProduct,
          offsetVariant: match.offsetVariant || input.offsetVariant,
          unit: input.unit || match.unit
        }
      : {
          ...input,
          group: 'OFFSET',
          offsetProduct: null,
          colorsFront: 4,
          colorsBack: sides === 2 ? 4 : 0
        };
    calcOffset = calculatePrice(db, offsetInput);
  } catch (_) { /* kích thước có thể vượt khổ Offset */ }

  if (!calcDigital && !calcOffset) return calculatePrice(db, input);
  if (!calcOffset) return calcDigital;
  if (!calcDigital) return calcOffset;

  if (Number(calcOffset.suggestedSellingPrice) <= Number(calcDigital.suggestedSellingPrice)) {
    const billed = Number(calcOffset.billedQty) || Number(calcOffset.quantity);
    const reqQty = Number(calcOffset.quantity) || 1;
    if (billed > reqQty) {
      calcOffset.price_optimization_note = `Tối ưu theo nấc Offset ${billed.toLocaleString('vi-VN')} ${calcOffset.baseUnit} (rẻ hơn In Nhanh)`;
    }
    return calcOffset;
  }
  return calcDigital;
}

module.exports = {
  calculatePrice, calculateOptimalPrice, detectOffsetTableMatch, mapOffsetCoucheVariant,
  fitOnSheet, sheetsNeeded, areaM2, inchToMm,
  DIG_TIER_LABELS, DIGITAL_SHEETS, DECAL_TIER_LABELS, DECAL_DEMI_BY_TIER, DECAL_TABLES,
  BOOK_PRINT_RATES, AVITECH_TABLES, DEMI_TIERS, GLUE_A4, GLUE_A5,
  OFFSET_SHEETS, OFFSET_PRICE_TABLES, LF_WORKSHOP_TABLE, LF_MATERIALS, calcDocumentSpiral
};
