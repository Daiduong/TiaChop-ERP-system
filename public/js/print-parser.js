// public/js/print-parser.js - Bộ phân tích câu yêu cầu in ấn dùng chung cho ERP, /portal và /partner
(function () {
  function parsePrintRequest(rawText) {
    const raw = String(rawText || '').trim();
    const s = raw.toLowerCase();
    const picked = [];

    const isComplex = /hộp cứng|hộp quà|hộp giấy|túi giấy|ép kim|ép nhũ|dập nổi|uv định hình/.test(s);

    let group = 'DIGITAL';
    let card = 'custom';
    let partnerPreset = 'custom_paper';
    let portalCard = 'custom';
    let productName = 'Ấn phẩm in';
    let wMm = 148, hMm = 210, qty = 500, unit = 'tờ', pcsPerUnit = 1;
    let paper = 'C150', sides = 2, lamination = 'NONE', material = 'HIFLEX';
    let offsetProduct = null;
    let hasExplicitDim = false, hasExplicitQty = false, hasExplicitPaper = false, hasExplicitSides = false, hasExplicitLam = false;
    let pages = null;
    let coverType = null;
    let hasGlass = null;
    let docSize = 'A4';
    const finishing = [];

    // 1. Nhận diện loại sản phẩm & chất liệu đặc trưng
    if (/namecard|danh thiếp|card visit/.test(s)) {
      card = 'namecard'; partnerPreset = 'namecard'; portalCard = 'namecard';
      productName = 'Namecard C300'; wMm = 90; hMm = 54; qty = 5; unit = 'hộp'; pcsPerUnit = 100;
      paper = 'C300'; lamination = 'MATTE_2S'; offsetProduct = 'NAMECARD';
    } else if (/decal vỡ|tem vỡ|bảo hành/.test(s)) {
      card = 'sticker'; partnerPreset = 'decal_vo'; portalCard = 'sticker';
      productName = 'Tem Decal Vỡ'; wMm = 30; hMm = 20; qty = 500; unit = 'con';
      paper = 'DECAL_VO'; sides = 1; lamination = 'NONE'; finishing.push('DIE_CUT_DEMI');
    } else if (/7 màu|bảy màu|hologram/.test(s)) {
      card = 'sticker'; partnerPreset = 'decal_7mau'; portalCard = 'sticker';
      productName = 'Tem Decal 7 Màu'; wMm = 50; hMm = 50; qty = 500; unit = 'con';
      paper = 'DECAL_7MAU'; sides = 1; lamination = 'NONE'; finishing.push('DIE_CUT_DEMI');
    } else if (/xi bạc/.test(s)) {
      card = 'sticker'; partnerPreset = 'decal_xibac'; portalCard = 'sticker';
      productName = 'Tem Decal Xi Bạc'; wMm = 50; hMm = 50; qty = 500; unit = 'con';
      paper = 'DECAL_XIBAC'; sides = 1; lamination = 'NONE'; finishing.push('DIE_CUT_DEMI');
    } else if (/decal trong/.test(s) && !/khổ lớn|bạt|standee|formex|format|fomex/.test(s)) {
      card = 'sticker'; partnerPreset = 'decal_trong'; portalCard = 'sticker';
      productName = 'Tem Decal Nhựa Trong'; wMm = 50; hMm = 50; qty = 500; unit = 'con';
      paper = 'DECAL_TRONG'; sides = 1; lamination = 'NONE'; finishing.push('DIE_CUT_DEMI');
    } else if (/decal sữa|decal nhựa/.test(s) && !/khổ lớn|bạt|standee|formex|format|fomex/.test(s)) {
      card = 'sticker'; partnerPreset = 'decal_sua'; portalCard = 'sticker';
      productName = 'Tem Decal Nhựa Sữa'; wMm = 50; hMm = 50; qty = 500; unit = 'con';
      paper = 'DECAL_SUA'; sides = 1; lamination = 'GLOSS_1S'; finishing.push('DIE_CUT_DEMI');
    } else if (/tem|sticker|decal|nhãn/.test(s) && !/khổ lớn|bạt|standee|formex|format|fomex/.test(s)) {
      card = 'sticker'; partnerPreset = 'decal_giay'; portalCard = 'sticker';
      productName = 'Tem / Sticker Decal'; wMm = 50; hMm = 50; qty = 500; unit = 'con';
      paper = 'DECAL_GIAY'; sides = 1; lamination = 'GLOSS_1S'; finishing.push('DIE_CUT_DEMI');
    } else if (/standee|hiflex|bạt|\bpp\b|backdrop|canvas|backlit|hộp đèn|vải silk|poster|formex|format|fomex/.test(s)) {
      group = 'LARGE_FORMAT'; card = 'banner'; portalCard = 'banner'; qty = 1; unit = 'tấm';
      if (/standee/.test(s)) {
        partnerPreset = 'lf_standee'; productName = 'Standee PP'; wMm = 800; hMm = 1800; unit = 'bộ'; material = 'PP'; finishing.push('STANDEE');
      } else if (/backlit|hộp đèn/.test(s)) {
        partnerPreset = 'lf_backlit'; productName = 'Backlit Film'; wMm = 1000; hMm = 600; material = 'BACKLIT';
      } else if (/canvas/.test(s)) {
        partnerPreset = 'lf_canvas'; productName = 'Tranh Canvas'; wMm = 600; hMm = 900; material = 'CANVAS';
      } else if (/silk/.test(s)) {
        partnerPreset = 'lf_canvas'; productName = 'Vải Silk'; wMm = 600; hMm = 900; material = 'SILK';
      } else if (/poster/.test(s)) {
        partnerPreset = 'lf_canvas'; productName = 'Poster Giấy Ảnh'; wMm = 600; hMm = 900; material = 'POSTER';
      } else if (/\bpp\b|formex|format|fomex/.test(s)) {
        partnerPreset = 'lf_pp_out'; productName = 'In PP'; wMm = 600; hMm = 900;
        material = /ngoài trời/.test(s) ? 'PP_OUTDOOR' : 'PP';
        if (/formex|format|fomex/.test(s)) finishing.push('MOUNT_FOAM');
      } else {
        partnerPreset = 'lf_hiflex'; productName = /đế xám/.test(s) ? 'Bạt Hiflex Đế Xám' : 'Bạt Hiflex / Quảng cáo';
        wMm = 2000; hMm = 1000; material = /đế xám/.test(s) ? 'HIFLEX_GRAY' : 'HIFLEX';
      }
    } else if (/lò xo|tài liệu|đóng cuốn/.test(s)) {
      group = 'DOCUMENT_SPIRAL'; card = 'doc_spiral'; portalCard = 'custom';
      productName = 'Tài liệu đóng lò xo'; qty = 10; unit = 'cuốn';
      docSize = /\ba5\b/.test(s) ? 'A5' : (/\ba3\b/.test(s) ? 'A3' : 'A4');
      partnerPreset = docSize === 'A5' ? 'doc_a5' : (docSize === 'A3' ? 'doc_a3' : 'doc_a4');
      wMm = docSize === 'A5' ? 148 : (docSize === 'A3' ? 297 : 210);
      hMm = docSize === 'A5' ? 210 : (docSize === 'A3' ? 420 : 297);
    } else if (/folder|bìa hồ sơ/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; partnerPreset = 'folder'; offsetProduct = 'FOLDER';
      productName = 'Folder / Bìa hồ sơ'; wMm = 220; hMm = 310; qty = 500; unit = 'cái'; paper = 'C300'; lamination = 'MATTE_1S';
    } else if (/bao thư|phong bì/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; qty = 1000; unit = 'cái'; sides = 1;
      if (/lớn|a4/.test(s)) { partnerPreset = 'envelope_l'; offsetProduct = 'ENVELOPE_L'; productName = 'Bao thư lớn A4'; wMm = 340; hMm = 250; paper = 'F120'; }
      else if (/trung/.test(s)) { partnerPreset = 'envelope_m'; offsetProduct = 'ENVELOPE_M'; productName = 'Bao thư trung'; wMm = 230; hMm = 160; paper = 'F120'; }
      else { partnerPreset = 'envelope_s'; offsetProduct = 'ENVELOPE_S'; productName = 'Bao thư nhỏ'; wMm = 220; hMm = 120; paper = 'F100'; }
    } else if (/lì xì|li xi/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; partnerPreset = 'red_envelope'; offsetProduct = 'RED_ENVELOPE';
      productName = 'Bao lì xì C150'; wMm = 80; hMm = 160; qty = 1000; unit = 'cái'; paper = 'C150'; sides = 1;
    } else if (/catalogue|catalog/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; partnerPreset = 'catalogue'; offsetProduct = 'CATALOGUE';
      productName = 'Catalogue A4'; wMm = 210; hMm = 297; qty = 500; unit = 'cuốn'; paper = 'C150'; lamination = 'MATTE_1S';
    } else if (/\btag\b|thẻ treo/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; partnerPreset = 'tag'; offsetProduct = 'TAG';
      productName = 'Tag treo'; wMm = 90; hMm = 54; qty = 500; unit = 'cái'; paper = 'C300'; lamination = 'MATTE_2S';
    } else if (/letterhead|tiêu đề/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; partnerPreset = 'letterhead'; offsetProduct = 'LETTERHEAD';
      productName = 'Giấy tiêu đề Letterhead A4'; wMm = 210; hMm = 297; qty = 1000; unit = 'tờ'; paper = 'F100'; sides = 1;
    } else if (/voucher|phiếu/.test(s)) {
      partnerPreset = 'voucher'; offsetProduct = 'VOUCHER';
      productName = 'Voucher / Phiếu'; wMm = 200; hMm = 70; qty = 500; unit = 'cái'; paper = 'C300'; lamination = 'MATTE_2S';
    } else if (/menu/.test(s)) {
      productName = 'Menu'; wMm = 210; hMm = 297; qty = 50; unit = 'tờ'; paper = 'C300'; lamination = 'MATTE_2S';
    } else if (/\ba4\b/.test(s)) {
      card = 'flyer_a4'; partnerPreset = 'flyer_a4'; portalCard = 'flyer_a4'; offsetProduct = 'FLYER_A4';
      productName = 'Tờ rơi A4'; wMm = 210; hMm = 297; qty = 500; unit = 'tờ';
    } else if (/\ba5\b/.test(s)) {
      card = 'flyer_a5'; partnerPreset = 'flyer_a5'; portalCard = 'flyer_a5'; offsetProduct = 'FLYER_A5';
      productName = 'Tờ rơi A5'; wMm = 148; hMm = 210; qty = 500; unit = 'tờ';
    }

    // 2. Kích thước (8.5x12cm, 5x5cm, 90x54mm, 2x3m, A3/A4/A5/A6)
    const dimMatch = s.match(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m\b)?/i);
    if (dimMatch) {
      const n1 = parseFloat(dimMatch[1].replace(',', '.'));
      const n2 = parseFloat(dimMatch[2].replace(',', '.'));
      const u = (dimMatch[3] || '').toLowerCase();
      if (u === 'mm') { wMm = Math.round(n1); hMm = Math.round(n2); }
      else if (u === 'm') { wMm = Math.round(n1 * 1000); hMm = Math.round(n2 * 1000); }
      else if (u === 'cm' || (n1 <= 60 && n2 <= 60)) { wMm = Math.round(n1 * 10); hMm = Math.round(n2 * 10); }
      else { wMm = Math.round(n1); hMm = Math.round(n2); }
      if (wMm > 0 && hMm > 0) {
        hasExplicitDim = true;
        picked.push(`${wMm}×${hMm}mm`);
        if (group === 'DIGITAL' && (Math.min(wMm, hMm) > 325 || Math.max(wMm, hMm) > 430)) {
          group = 'LARGE_FORMAT'; unit = 'tấm';
        }
      }
    } else if (/\ba6\b/.test(s)) {
      wMm = 105; hMm = 148; hasExplicitDim = true; picked.push('A6');
    } else if (/\ba3\b/.test(s) && group !== 'DOCUMENT_SPIRAL') {
      wMm = 297; hMm = 420; hasExplicitDim = true; picked.push('A3');
    }

    // 3. Số trang (cho tài liệu lò xo)
    const pagesMatch = s.match(/(\d+)\s*trang/);
    if (pagesMatch) {
      pages = Math.max(1, parseInt(pagesMatch[1], 10));
      picked.push(`${pages} trang`);
    }

    // 4. Số lượng & đơn vị
    const cleanedForQty = s
      .replace(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m\b)?/gi, ' ')
      .replace(/\b(?:[cfi]\s*\d{2,3}|iv\s*\d{2,3}|b\s*300)\b/gi, ' ')
      .replace(/\b[12]\s*mặt\b/gi, ' ')
      .replace(/\b\d+\s*trang\b/gi, ' ')
      .replace(/\ba[3456]\b/gi, ' ');
    const qtyMatch = cleanedForQty.match(/(\d+(?:[.,]\d{3})+|\d+)\s*(tờ|con|cái|hộp|cuốn|bộ|tấm|tem|phiếu|chiếc|c\b)?/);
    if (qtyMatch) {
      const parsedQty = parseInt(qtyMatch[1].replace(/[.,]/g, ''), 10);
      if (parsedQty > 0) {
        qty = parsedQty;
        hasExplicitQty = true;
        if (qtyMatch[2]) unit = qtyMatch[2] === 'c' ? 'cái' : qtyMatch[2];
        picked.push(`SL ${qty.toLocaleString('vi-VN')} ${unit}`);
      }
    }

    // 5. Chất liệu giấy (chỉ ghi đè khi chưa phải decal đặc biệt/khổ lớn)
    if (group !== 'LARGE_FORMAT' && group !== 'DOCUMENT_SPIRAL') {
      const paperChecks = [
        [/\bc\s*100\b|couche\s*100/, 'C100'],
        [/\bc\s*115\b|couche\s*115/, 'C115'],
        [/\bc\s*150\b|couche\s*150/, 'C150'],
        [/\bc\s*200\b|couche\s*200/, 'C200'],
        [/\bc\s*250\b|couche\s*250/, 'C250'],
        [/\bc\s*300\b|couche\s*300/, 'C300'],
        [/\bf\s*80\b|fort\s*80/, 'F80'],
        [/\bf\s*100\b|fort\s*100/, 'F100'],
        [/\bf\s*120\b|fort\s*120/, 'F120'],
        [/ivory|i\s*300/, 'I300'],
        [/bristol|b\s*300/, 'B300'],
        [/kraft/, 'KRAFT250']
      ];
      for (const [rx, code] of paperChecks) {
        if (rx.test(s)) { paper = code; hasExplicitPaper = true; picked.push(code); break; }
      }
    }

    // 6. Số mặt & cán màng
    if (/1\s*mặt|4\/0/.test(s)) { sides = 1; hasExplicitSides = true; picked.push('1 mặt'); }
    else if (/2\s*mặt|4\/4/.test(s)) { sides = 2; hasExplicitSides = true; picked.push('2 mặt'); }

    if (/cán mờ\s*2|mờ\s*2\s*m/.test(s)) { lamination = 'MATTE_2S'; hasExplicitLam = true; picked.push('Cán mờ 2M'); }
    else if (/cán mờ\s*1|mờ\s*1\s*m|cán mờ/.test(s)) { lamination = 'MATTE_1S'; hasExplicitLam = true; picked.push('Cán mờ 1M'); }
    else if (/cán bóng\s*2|bóng\s*2\s*m/.test(s)) { lamination = 'GLOSS_2S'; hasExplicitLam = true; picked.push('Cán bóng 2M'); }
    else if (/cán bóng\s*1|bóng\s*1\s*m|cán bóng/.test(s)) { lamination = 'GLOSS_1S'; hasExplicitLam = true; picked.push('Cán bóng 1M'); }
    else if (/không cán|ko cán/.test(s)) { lamination = 'NONE'; hasExplicitLam = true; picked.push('Không cán'); }

    // 7. Gia công sau in
    const addFin = (code, label) => { if (!finishing.includes(code)) { finishing.push(code); picked.push(label); } };
    if (/bế demi|\bdemi\b/.test(s)) addFin('DIE_CUT_DEMI', 'Bế demi');
    if (/bo góc|bo 4 góc/.test(s)) addFin('CORNER_ROUND', 'Bo góc');
    if (/cấn|gấp đôi|gấp 3|\bgấp\b/.test(s) && !/lấy gấp|in gấp/.test(s)) addFin('FOLD', 'Cấn gấp');
    if (/bấm kim|đóng ghim/.test(s)) addFin('STAPLE_SADDLE', 'Bấm kim');
    if (/lò xo/.test(s) && group !== 'DOCUMENT_SPIRAL') addFin('SPIRAL_BIND', 'Lò xo');
    if (/keo nhiệt/.test(s)) addFin(/\ba5\b/.test(s) ? 'GLUE_BIND_A5' : 'GLUE_BIND_A4', 'Keo nhiệt');
    if (group === 'LARGE_FORMAT') {
      if (/khoen/.test(s)) addFin('EYELET', 'Đóng khoen');
      if (/dán biên|xỏ cây/.test(s)) addFin('HEM', 'Dán biên');
      if (/standee/.test(s)) addFin('STANDEE', 'Chân standee');
      if (/lắp đặt/.test(s)) addFin('INSTALL', 'Lắp đặt');
      if (/cán màng|cán mờ|cán bóng/.test(s)) addFin('LAMINATE', 'Cán màng');
    }

    if (group === 'DOCUMENT_SPIRAL') {
      if (/bìa mềm/.test(s)) coverType = 'Bìa mềm';
      if (/không kính|không mica/.test(s)) hasGlass = false;
    }

    const isRush = /lấy gấp|in gấp|trong ngày|lấy liền/.test(s);
    if (isRush) picked.push('⚡ Lấy gấp');

    return {
      raw, isComplex,
      group, card, partnerPreset, portalCard, offsetProduct,
      productName, wMm, hMm, qty, unit, pcsPerUnit,
      paper, sides, lamination, material, finishing,
      docSize, pages, coverType, hasGlass, isRush,
      hasExplicitDim, hasExplicitQty, hasExplicitPaper, hasExplicitSides, hasExplicitLam,
      picked
    };
  }

  window.PrintParser = { parse: parsePrintRequest };
})();
