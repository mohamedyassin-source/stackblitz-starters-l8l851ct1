'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { supabase } from '@/lib/supabase';

/* ───────────────────────── Helpers ───────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');

const formatLocalYMD = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const cleanCode = (code: any) =>
  code === null || code === undefined ? '' : String(code).replace(/\s+/g, '').toLowerCase().replace(/^0+(?=.)/, '');

const getTimestamp = (v: any): number => {
  if (!v) return 0;
  if (v instanceof Date) return isNaN(v.getTime()) ? 0 : v.getTime();

  const s = String(v).trim();

  let m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0);
    if (!isNaN(d.getTime())) return d.getTime();
  }

  m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
  if (m) {
    const d = new Date(+m[3], +m[2] - 1, +m[1], 12, 0, 0);
    if (!isNaN(d.getTime())) return d.getTime();
  }

  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? 0 : fallback.getTime();
};

/** حساب نهاية العقد الجديد (+سنة) بدون شحط أيام بسبب التوقيت */
const calcNextYearEndDate = (oldEndStr: string | null | undefined): string => {
  const baseTs = getTimestamp(oldEndStr);
  const base = baseTs ? new Date(baseTs) : new Date();
  const y = base.getFullYear();
  const m = base.getMonth();
  const d = base.getDate();
  // بداية العقد الجديد = نهاية القديم + يوم، ونهاية الجديد = البداية + سنة - يوم
  const nextEnd = new Date(Date.UTC(y + 1, m, d));
  return nextEnd.toISOString().slice(0, 10);
};

const pickLatestContract = (list: any[]) => {
  if (!list || !list.length) return undefined;

  const isActive = (c: any) => {
    const st = String(c.status || '').trim().toLowerCase();
    return st === 'active' || st === 'نشط' ? 1 : 0;
  };

  return [...list].sort((a, b) => {
    const actA = isActive(a);
    const actB = isActive(b);
    if (actA !== actB) return actB - actA;

    const sA = getTimestamp(a.contract_start_date);
    const sB = getTimestamp(b.contract_start_date);
    if (sA !== sB) return sB - sA;

    const eA = a.contract_end_date ? getTimestamp(a.contract_end_date) : Infinity;
    const eB = b.contract_end_date ? getTimestamp(b.contract_end_date) : Infinity;
    if (eA !== eB) return eB - eA;

    const idA = parseInt(a.contract_id || 0, 10);
    const idB = parseInt(b.contract_id || 0, 10);
    if (!isNaN(idA) && !isNaN(idB) && idA !== idB) return idB - idA;

    return 0;
  })[0];
};

const getRetirementDate = (birthDateRaw: any) => {
  const ts = getTimestamp(birthDateRaw);
  if (ts === 0) return null;
  const birthDate = new Date(ts);
  return new Date(birthDate.getFullYear() + 60, birthDate.getMonth(), birthDate.getDate(), 12, 0, 0);
};

const getDaysRemaining = (dateInput: any) => {
  const ts = getTimestamp(dateInput);
  if (ts === 0) return null;
  const end = new Date(ts);
  end.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.ceil((end.getTime() - today.getTime()) / (1000 * 3600 * 24));
};

/** فحص هل الموظف تحت إجراء تحويل / إيقاف مؤقت */
const getTransferHoldLabel = (emp: any): string | null => {
  const dept = String(emp?.department || '').trim();
  const job = String(emp?.job_title || '').trim();
  const reason = String(emp?.termination_reason || emp?.TerminationReason || '').trim();

  if (reason) return reason;
  if (dept.includes('تحويل')) return 'تحويلات تحت الاعتماد';
  if (job.includes('ايقاف راتب')) return 'إيقاف راتب';
  return null;
};

/** قراءة اسم المستخدم الحالي لتسجيله في سجل المراقبة audit_logs */
const getActiveUserName = (): string => {
  if (typeof window === 'undefined') return 'مدير النظام';
  try {
    const raw = localStorage.getItem('session_user');
    if (!raw) return 'مدير النظام';
    const parsed = JSON.parse(raw);
    return parsed.employee_name || parsed.username || parsed.name || 'مدير النظام';
  } catch {
    return 'مدير النظام';
  }
};

/* ───────────────────────── Component ───────────────────────── */

export default function AlertsPage() {
  const [employees, setEmployees] = useState<any[]>([]);
  const [renewals, setRenewals] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  const [severityTab, setSeverityTab] = useState<'all' | 'critical' | 'warning' | 'notice' | 'retirement'>('warning');

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCompany, setSelectedCompany] = useState('');
  const [selectedDept, setSelectedDept] = useState('');

  const fetchAllRows = async (tableName: string, selectFields = '*', filterEq?: { col: string; val: any }) => {
    let allRows: any[] = [];
    let from = 0;
    const step = 1000;
    while (true) {
      let query = supabase.from(tableName).select(selectFields).range(from, from + step - 1);
      if (filterEq) query = query.eq(filterEq.col, filterEq.val);
      const { data, error } = await query;
      if (error || !data || data.length === 0) break;
      allRows = [...allRows, ...data];
      if (data.length < step) break;
      from += step;
    }
    return allRows;
  };

  const fetchAllData = async () => {
    setLoading(true);
    try {
      const [empData, contData, renData] = await Promise.all([
        fetchAllRows('employees'),
        fetchAllRows('contracts'),
        fetchAllRows('renewal_requests'),
      ]);

      const contractsMap = new Map<string, any[]>();
      contData.forEach((c) => {
        if (!c) return;
        const code = cleanCode(c.employee_code);
        if (!contractsMap.has(code)) contractsMap.set(code, []);
        contractsMap.get(code)?.push(c);
      });

      const mergedEmployees = empData
        .filter((e) => {
          if (!e) return false;
          const st = String(e.status || 'Active').trim().toLowerCase();
          return st !== 'inactive' && st !== 'terminated' && e.contract_type !== 'إنهاء تعاقد';
        })
        .map((emp) => {
          const empCodeClean = cleanCode(emp.employee_code);
          const empContracts = contractsMap.get(empCodeClean) || [];
          const latestContract = pickLatestContract(empContracts);

          const finalType = latestContract ? latestContract.contract_type : emp.contract_type;
          const finalStart = latestContract ? latestContract.contract_start_date : emp.contract_start_date || emp.hiring_date;
          const finalEnd = latestContract ? latestContract.contract_end_date : emp.contract_end_date;

          return {
            ...emp,
            contract_type: finalType || '—',
            contract_start_date: finalStart || null,
            contract_end_date: finalEnd || null,
          };
        });

      setEmployees(mergedEmployees);
      setRenewals(renData || []);
    } catch (err) {
      console.error('Error fetching data from Supabase:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAllData();
  }, []);

  const companiesList = Array.from(new Set(employees.map((e) => e.company).filter(Boolean)));
  const deptsList = Array.from(new Set(employees.map((e) => e.department).filter(Boolean)));

  const alertItems = useMemo(() => {
    return employees
      .map((emp) => {
        const cType = String(emp.contract_type || '');
        const job = String(emp.job_title || '');

        const isPermanent = cType.includes('دائم') || cType.includes('غير محدد') || job.includes('دائم');
        const isAlreadyOverAge = cType.includes('فوق السن') || cType.includes('مكافأة شاملة');

        const days = getDaysRemaining(emp.contract_end_date);
        const retirementDate = getRetirementDate(emp.birth_date);
        const daysToRetirement = getDaysRemaining(retirementDate);

        let ageLevel: 'critical' | 'warning' | 'retirement' | 'safe' = 'safe';
        if (!isAlreadyOverAge && daysToRetirement !== null && daysToRetirement <= 90) {
          if (daysToRetirement < 0) ageLevel = 'critical';
          else if (daysToRetirement <= 30) ageLevel = 'warning';
          else ageLevel = 'retirement';
        }

        let contractLevel: 'critical' | 'warning' | 'notice' | 'safe' = 'safe';
        if (!isPermanent && days !== null && days <= 90) {
          if (days < 0) contractLevel = 'critical';
          else if (days <= 30) contractLevel = 'warning';
          else contractLevel = 'notice';
        }

        let finalLevel: 'critical' | 'warning' | 'notice' | 'retirement' | 'safe' = 'safe';
        let alertReason: 'age' | 'contract' = 'contract';
        const weights = { critical: 4, warning: 3, notice: 2, retirement: 1, safe: 0 };

        if (isPermanent) {
          finalLevel = ageLevel;
          alertReason = 'age';
        } else if (isAlreadyOverAge) {
          finalLevel = contractLevel;
          alertReason = 'contract';
        } else {
          if (weights[ageLevel] > weights[contractLevel]) {
            finalLevel = ageLevel;
            alertReason = 'age';
          } else {
            finalLevel = contractLevel;
            alertReason = 'contract';
          }
        }

        const safeCode = String(emp.employee_code).trim().replace(/^0+/, '');
        const empRens = renewals
          .filter((r) => String(r.employee_code).trim().replace(/^0+/, '') === safeCode)
          .sort((a, b) => String(b.request_id || '').localeCompare(String(a.request_id || '')));

        const latestRenewal = empRens[0];
        const isRejected = String(latestRenewal?.status || '').includes('Rejected');
        const isSigned = String(latestRenewal?.signature_status || '').includes('تم التوقيع');
        const isApprovedWaitingSign = latestRenewal?.status === 'Approved' && !isSigned;
        const hasActiveRequest = !!latestRenewal && !isRejected && !isSigned;

        return {
          ...emp,
          holdLabel: getTransferHoldLabel(emp),
          daysRemaining: days,
          daysToRetirement: daysToRetirement,
          retirementDateStr: retirementDate ? formatLocalYMD(retirementDate) : null,
          alertLevel: finalLevel,
          alertReason: alertReason,
          hasActiveRequest: hasActiveRequest,
          isApprovedWaitingSign: isApprovedWaitingSign,
          requestStatus: latestRenewal?.status || 'لا يوجد',
        };
      })
      .filter((item) => item.alertLevel !== 'safe')
      .sort((a, b) => {
        if (a.alertLevel === 'critical' && b.alertLevel !== 'critical') return -1;
        if (b.alertLevel === 'critical' && a.alertLevel !== 'critical') return 1;

        const aDays = a.alertReason === 'age' ? a.daysToRetirement : a.daysRemaining;
        const bDays = b.alertReason === 'age' ? b.daysToRetirement : b.daysRemaining;
        return (aDays ?? 999) - (bDays ?? 999);
      });
  }, [employees, renewals]);

  const filteredAlerts = useMemo(() => {
    return alertItems.filter((item) => {
      if (severityTab !== 'all' && item.alertLevel !== severityTab) return false;

      const term = searchTerm.toLowerCase();
      const matchesSearch =
        !term ||
        String(item.employee_code).toLowerCase().includes(term) ||
        String(item.employee_name).toLowerCase().includes(term) ||
        String(item.holdLabel || '').toLowerCase().includes(term);
      const matchesComp = !selectedCompany || item.company === selectedCompany;
      const matchesDept = !selectedDept || item.department === selectedDept;

      return matchesSearch && matchesComp && matchesDept;
    });
  }, [alertItems, severityTab, searchTerm, selectedCompany, selectedDept]);

  const counts = useMemo(() => {
    return {
      critical: alertItems.filter((i) => i.alertLevel === 'critical').length,
      warning: alertItems.filter((i) => i.alertLevel === 'warning').length,
      notice: alertItems.filter((i) => i.alertLevel === 'notice').length,
      retirement: alertItems.filter((i) => i.alertLevel === 'retirement').length,
      all: alertItems.length,
    };
  }, [alertItems]);

  const handleQuickRenewal = async (emp: any) => {
    setActionLoading(true);
    try {
      const contractType = String(emp.contract_type || '');
      const isAlreadyOverAge = contractType.includes('فوق السن') || contractType.includes('مكافأة شاملة');

      if (emp.daysToRetirement !== null && emp.daysToRetirement <= 365 && !isAlreadyOverAge) {
        alert(
          `🚨 تنبيه خطر!\n\nالموظف (${emp.employee_name}) سيبلغ (أو تجاوز) سن التقاعد (60) بتاريخ ${emp.retirementDateStr}.\n\nلا يمكن للسيستم إنشاء تجديد آلي بسنة كاملة. يرجى التوجه لصفحة "العقود" لإنشاء نموذج بمدة مخصصة لا تتجاوز تاريخ تقاعده، أو تجديده بنوع عقد "فوق السن".`
        );
        setActionLoading(false);
        return;
      }

      const currentYear = new Date().getFullYear();
      const reqId = `RR-${currentYear}-${Math.floor(1000 + Math.random() * 9000)}`;
      const newEndDateStr = calcNextYearEndDate(emp.contract_end_date);
      const parsedCode = parseInt(String(emp.employee_code).trim(), 10);

      const payload = {
        request_id: reqId,
        employee_code: isNaN(parsedCode) ? emp.employee_code : parsedCode,
        employee_name: emp.employee_name,
        department: emp.department,
        job_title: emp.job_title,
        company: emp.company,
        contract_end_date: emp.contract_end_date,
        new_contract_end_date: newEndDateStr,
        renewal_months: 12,
        status: 'Pending_Project_Manager',
        signature_status: 'قيد التوقيع',
        request_date: formatLocalYMD(new Date()),
      };

      const { error } = await supabase.from('renewal_requests').insert([payload]);
      if (error) throw error;

      // تسجيل الحركة باسم المستخدم الحالي في سجل المراقبة
      await supabase.from('audit_logs').insert([
        {
          action_type: 'إنشاء طلب تجديد',
          details: `إرسال طلب تجديد (${reqId}) للموظف [${emp.employee_name}] كود (${emp.employee_code}) لنهاية متوقعة (${newEndDateStr})`,
          user_name: getActiveUserName(),
        },
      ]);

      alert(`تم تحويل الموظف بنجاح إلى دورة الاعتماد ✅`);
      fetchAllData();
    } catch (error: any) {
      console.error(error);
      alert('خطأ أثناء إنشاء الطلب: ' + error.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSendEmailReport = async () => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/cron?type=${severityTab}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'فشل الاتصال بـ Cron API');
      alert(data.message || 'تم إرسال تقرير التنبيهات بنجاح ✅');
    } catch (err: any) {
      alert('حدث خطأ في إرسال البريد: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const getButtonText = () => {
    if (actionLoading) return 'جاري الإرسال...';
    if (severityTab === 'critical') return `📧 إرسال تقرير الخطر القانوني (${counts.critical})`;
    if (severityTab === 'warning') return `📧 إرسال تقرير التنبيه الحرج (${counts.warning})`;
    if (severityTab === 'notice') return `📧 إرسال تقرير الإنذار القياسي (${counts.notice})`;
    if (severityTab === 'retirement') return `📧 إرسال تقرير رادار المعاشات (${counts.retirement})`;
    return `📧 إرسال التقرير المجمع للكل (${counts.all})`;
  };

  return (
    <div style={{ paddingBottom: '40px', direction: 'rtl' }}>
      <style>{`
        @keyframes pulse-border {
          0% { box-shadow: 0 0 0 0 rgba(249, 115, 22, 0.4); border-color: #f97316; }
          70% { box-shadow: 0 0 0 15px rgba(249, 115, 22, 0); border-color: #fdba74; }
          100% { box-shadow: 0 0 0 0 rgba(249, 115, 22, 0); border-color: #f97316; }
        }
        @keyframes pulse-row-bg {
          0% { background-color: #fff7ed; }
          50% { background-color: #ffedd5; }
          100% { background-color: #fff7ed; }
        }
        .pulse-critical-card {
          animation: pulse-border 2s infinite !important;
          border-width: 2px !important;
        }
        .pulse-critical-row {
          animation: pulse-row-bg 2s infinite;
        }
        .modern-stat-card {
          background: #ffffff;
          border-radius: 8px;
          border: 1px solid #e2e8f0;
          border-right: 4px solid var(--theme-color);
          border-bottom: 4px solid var(--theme-color);
          padding: 16px;
          cursor: pointer;
          transition: transform 0.2s ease, box-shadow 0.2s ease;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          min-height: 90px;
          box-shadow: 0 1px 3px rgba(0,0,0,0.05);
        }
        .modern-stat-card:hover {
          transform: translateY(-2px);
          box-shadow: 0 10px 15px -3px rgba(0,0,0,0.08);
          background: #f8fafc;
        }
        .modern-stat-card.active {
          background: #f8fafc;
          border-color: var(--theme-color);
          box-shadow: 0 0 0 1px var(--theme-color) inset;
        }
        .card-icon-box {
          width: 32px; height: 32px;
          border-radius: 6px;
          display: flex; align-items: center; justify-content: center;
          font-size: 16px;
          background: var(--icon-bg);
          color: var(--theme-color);
        }
      `}</style>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '20px', color: '#0f172a', fontWeight: '900' }}>🚨 صفحة العمليات والتنبيهات </h3>
          <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#64748b', fontWeight: 'bold' }}>
            رصد المخاطر القانونية، التجاوزات الزمنية، وتنبيهات سن التقاعد (شاملة حالات التحويل تحت الإجراء)
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            onClick={handleSendEmailReport}
            disabled={actionLoading}
            style={{
              background: '#10b981',
              color: '#fff',
              border: 0,
              padding: '10px 16px',
              borderRadius: '8px',
              fontSize: '12px',
              fontWeight: 'bold',
              cursor: actionLoading ? 'not-allowed' : 'pointer',
              opacity: actionLoading ? 0.7 : 1,
              boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
            }}
          >
            {getButtonText()}
          </button>
          <button
            onClick={fetchAllData}
            disabled={actionLoading}
            style={{
              background: '#ffffff',
              color: '#0f172a',
              border: '1px solid #cbd5e1',
              padding: '10px 16px',
              borderRadius: '8px',
              fontSize: '12px',
              fontWeight: 'bold',
              cursor: actionLoading ? 'not-allowed' : 'pointer',
              boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
            }}
          >
            🔄 فحص السجلات الآن
          </button>
        </div>
      </div>

      {counts.warning > 0 && (
        <div
          style={{
            background: 'linear-gradient(90deg, #f97316, #c2410c)',
            color: '#fff',
            padding: '16px 24px',
            borderRadius: '12px',
            marginBottom: '24px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
            boxShadow: '0 10px 15px -3px rgba(249, 115, 22, 0.3)',
            border: '1px solid #fb923c',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <span style={{ fontSize: '32px', animation: 'bounce 2s infinite' }}>⏳</span>
            <div>
              <div style={{ fontWeight: '900', fontSize: '16px', marginBottom: '4px' }}>تنبيه استباقي هام!</div>
              <div style={{ fontSize: '13px', opacity: 0.9 }}>
                النظام يرصد عدد{' '}
                <strong style={{ fontSize: '16px', background: '#fff', color: '#ea580c', padding: '2px 8px', borderRadius: '4px' }}>
                  {counts.warning}
                </strong>{' '}
                عقود في المرحلة &quot;الحرجة جداً&quot; (تنتهي خلال 30 يوماً). يرجى سرعة التجديد والتوقيع لتفادي الدخول في الخطر القانوني!
              </div>
            </div>
          </div>
          <button
            onClick={() => setSeverityTab('warning')}
            style={{
              background: '#ffffff',
              color: '#ea580c',
              border: 0,
              padding: '10px 20px',
              borderRadius: '8px',
              fontWeight: '900',
              fontSize: '13px',
              cursor: 'pointer',
              boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
            }}
          >
            عرض العقود الحرجة 🏃‍♂️
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px', marginBottom: '24px' }}>
        <div
          className={`modern-stat-card ${severityTab === 'critical' ? 'active' : ''}`}
          style={{ '--theme-color': '#ef4444', '--icon-bg': '#fef2f2' } as React.CSSProperties}
          onClick={() => setSeverityTab('critical')}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#64748b' }}>خطر قانوني</span>
            <div className="card-icon-box">🔴</div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ fontSize: '26px', fontWeight: '900', color: '#0f172a', lineHeight: '1' }}>{counts.critical}</div>
            <div style={{ fontSize: '11px', color: '#ef4444', fontWeight: 'bold' }}>تجاوزت التاريخ أو السن</div>
          </div>
        </div>

        <div
          className={`modern-stat-card ${severityTab === 'warning' ? 'active' : ''} ${counts.warning > 0 ? 'pulse-critical-card' : ''}`}
          style={{ '--theme-color': '#f97316', '--icon-bg': '#fff7ed' } as React.CSSProperties}
          onClick={() => setSeverityTab('warning')}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#64748b' }}>حرج جداً</span>
            <div className="card-icon-box">🟠</div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ fontSize: '26px', fontWeight: '900', color: '#0f172a', lineHeight: '1' }}>{counts.warning}</div>
            <div style={{ fontSize: '11px', color: '#f97316', fontWeight: 'bold' }}>أقل من 30 يوم</div>
          </div>
        </div>

        <div
          className={`modern-stat-card ${severityTab === 'notice' ? 'active' : ''}`}
          style={{ '--theme-color': '#f59e0b', '--icon-bg': '#fffbeb' } as React.CSSProperties}
          onClick={() => setSeverityTab('notice')}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#64748b' }}>إنذار قياسي</span>
            <div className="card-icon-box">🟡</div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ fontSize: '26px', fontWeight: '900', color: '#0f172a', lineHeight: '1' }}>{counts.notice}</div>
            <div style={{ fontSize: '11px', color: '#f59e0b', fontWeight: 'bold' }}>أقل من 90 يوم</div>
          </div>
        </div>

        <div
          className={`modern-stat-card ${severityTab === 'retirement' ? 'active' : ''}`}
          style={{ '--theme-color': '#8b5cf6', '--icon-bg': '#f3e8ff' } as React.CSSProperties}
          onClick={() => setSeverityTab('retirement')}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#64748b' }}>رادار المعاشات (60)</span>
            <div className="card-icon-box">👴</div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ fontSize: '26px', fontWeight: '900', color: '#0f172a', lineHeight: '1' }}>{counts.retirement}</div>
            <div style={{ fontSize: '11px', color: '#8b5cf6', fontWeight: 'bold' }}>يبلغون السن قريباً</div>
          </div>
        </div>

        <div
          className={`modern-stat-card ${severityTab === 'all' ? 'active' : ''}`}
          style={{ '--theme-color': '#475569', '--icon-bg': '#f1f5f9' } as React.CSSProperties}
          onClick={() => setSeverityTab('all')}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#64748b' }}>صندوق التنبيهات</span>
            <div className="card-icon-box">📂</div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ fontSize: '26px', fontWeight: '900', color: '#0f172a', lineHeight: '1' }}>{counts.all}</div>
            <div style={{ fontSize: '11px', color: '#475569', fontWeight: 'bold' }}>كافة المخاطر</div>
          </div>
        </div>
      </div>

      <div
        style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          padding: '16px',
          borderRadius: '16px',
          marginBottom: '20px',
          display: 'flex',
          gap: '12px',
          alignItems: 'center',
          flexWrap: 'wrap',
          boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
        }}
      >
        <input
          type="text"
          placeholder="بحث بالاسم أو الكود أو سبب التحويل..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', outline: 'none', width: '240px', fontWeight: 'bold' }}
        />
        <select
          value={selectedCompany}
          onChange={(e) => setSelectedCompany(e.target.value)}
          style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', outline: 'none', fontWeight: 'bold' }}
        >
          <option value="">🏢 كل الشركات</option>
          {companiesList.map((c: any, i) => (
            <option key={i} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          value={selectedDept}
          onChange={(e) => setSelectedDept(e.target.value)}
          style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', outline: 'none', fontWeight: 'bold' }}
        >
          <option value="">💼 كل الإدارات</option>
          {deptsList.map((d: any, i) => (
            <option key={i} value={d}>
              {d}
            </option>
          ))}
        </select>
        <button
          onClick={() => {
            setSearchTerm('');
            setSelectedCompany('');
            setSelectedDept('');
          }}
          style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', padding: '8px 16px', borderRadius: '8px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer', color: '#334155' }}
        >
          إعادة ضبط
        </button>
        <div style={{ flex: 1, textAlign: 'left', fontSize: '12px', color: '#64748b', fontWeight: 'bold' }}>
          تنبيهات بالقائمة: <span style={{ color: '#4f46e5' }}>{filteredAlerts.length}</span>
        </div>
      </div>

      <div className="table-responsive" style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', overflowX: 'auto', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
        {loading ? (
          <div style={{ padding: '60px', textAlign: 'center', fontSize: '14px', fontWeight: 'bold', color: '#64748b' }}>جاري فحص السجلات وتحليل البيانات... ⏳</div>
        ) : (
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right', fontSize: '11.5px', whiteSpace: 'nowrap' }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 10 }}>
              <tr>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>تحذير</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>الكود</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>الموظف</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>الإدارة</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>النوع / الانتهاء</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', textAlign: 'center' }}>الإنذار الزمني</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', textAlign: 'center' }}>حالة الإجراء</th>
                <th style={{ padding: '14px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', textAlign: 'center' }}>قرار الـ HR</th>
              </tr>
            </thead>
            <tbody>
              {filteredAlerts.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: '40px', textAlign: 'center', color: '#10b981', fontWeight: 'bold' }}>
                    لا توجد مخاطر أو تنبيهات.. وضع السجلات ممتاز! 🎉
                  </td>
                </tr>
              ) : (
                filteredAlerts.map((item) => (
                  <tr
                    key={item.employee_code}
                    className={item.alertLevel === 'warning' ? 'pulse-critical-row' : ''}
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      background: item.alertLevel === 'critical' ? '#fef2f2' : item.holdLabel ? '#faf5ff' : 'transparent',
                      transition: 'background-color 0.3s',
                    }}
                  >
                    <td style={{ padding: '12px' }}>
                      {item.alertLevel === 'critical' && (
                        <span style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold' }}>
                          🔴 كارثي
                        </span>
                      )}
                      {item.alertLevel === 'warning' && (
                        <span style={{ background: '#fff7ed', color: '#ea580c', border: '1px solid #fed7aa', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold' }}>
                          🟠 حرج
                        </span>
                      )}
                      {item.alertLevel === 'notice' && (
                        <span style={{ background: '#fffbeb', color: '#d97706', border: '1px solid #fde68a', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold' }}>
                          🟡 تنبيه
                        </span>
                      )}
                      {item.alertLevel === 'retirement' && (
                        <span style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #e9d5ff', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold' }}>
                          👴 سن معاش
                        </span>
                      )}
                    </td>

                    <td style={{ padding: '12px', fontWeight: 'bold', fontFamily: 'monospace', color: item.holdLabel ? '#6d28d9' : '#4f46e5' }}>{item.employee_code}</td>
                    <td style={{ padding: '12px', fontWeight: 'bold', color: '#0f172a' }}>
                      <span>{item.employee_name}</span>
                      {item.holdLabel && (
                        <span
                          style={{
                            marginRight: '8px',
                            background: '#f3e8ff',
                            color: '#6d28d9',
                            border: '1px solid #ddd6fe',
                            padding: '2px 7px',
                            borderRadius: '6px',
                            fontSize: '10px',
                            fontWeight: 'bold',
                          }}
                        >
                          ⏸️ {item.holdLabel}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px', color: '#64748b', fontWeight: '500' }}>{item.department || '—'}</td>

                    <td style={{ padding: '12px', fontFamily: 'monospace', fontWeight: 'bold' }}>
                      <div style={{ color: '#2563eb', fontSize: '10px', marginBottom: '2px' }}>{item.contract_type}</div>
                      {item.contract_end_date || '—'}
                    </td>

                    <td style={{ padding: '12px', textAlign: 'center' }}>
                      {item.alertReason === 'age' ? (
                        (item.daysToRetirement ?? 0) < 0 ? (
                          <span style={{ fontWeight: 'bold', color: '#dc2626' }}>تجاوز 60 بـ {Math.abs(item.daysToRetirement ?? 0)} يوم</span>
                        ) : (
                          <span style={{ fontWeight: 'bold', color: '#7e22ce' }}>يبلغ 60 بعد {item.daysToRetirement} يوم</span>
                        )
                      ) : (
                        <span style={{ fontWeight: 'bold', color: (item.daysRemaining ?? 0) < 0 ? '#dc2626' : (item.daysRemaining ?? 0) <= 30 ? '#ea580c' : '#10b981' }}>
                          {(item.daysRemaining ?? 0) < 0 ? `منتهي منذ ${Math.abs(item.daysRemaining ?? 0)} يوم` : `متبقي ${item.daysRemaining ?? 0} يوم`}
                        </span>
                      )}
                    </td>

                    <td style={{ padding: '12px', textAlign: 'center' }}>
                      {item.isApprovedWaitingSign ? (
                        <span style={{ background: '#fff7ed', color: '#ea580c', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold', border: '1px solid #fed7aa' }}>
                          بانتظار التوقيع ✍️
                        </span>
                      ) : item.hasActiveRequest ? (
                        <span style={{ background: '#eff6ff', color: '#2563eb', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold', border: '1px solid #bfdbfe' }}>
                          تحت الاعتماد ⏳
                        </span>
                      ) : (
                        <span style={{ background: '#ffffff', color: '#64748b', padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold', border: '1px solid #cbd5e1' }}>
                          بدون إجراء ⚠️
                        </span>
                      )}
                    </td>

                    <td style={{ padding: '12px', textAlign: 'center' }}>
                      <button
                        onClick={() => handleQuickRenewal(item)}
                        disabled={item.hasActiveRequest || actionLoading}
                        style={{
                          background: item.hasActiveRequest ? '#f1f5f9' : '#4f46e5',
                          color: item.hasActiveRequest ? '#94a3b8' : '#ffffff',
                          border: item.hasActiveRequest ? '1px solid #cbd5e1' : 0,
                          padding: '6px 12px',
                          borderRadius: '6px',
                          fontSize: '10px',
                          fontWeight: 'bold',
                          cursor: item.hasActiveRequest || actionLoading ? 'not-allowed' : 'pointer',
                          boxShadow: item.hasActiveRequest ? 'none' : '0 2px 4px rgba(79, 70, 229, 0.2)',
                        }}
                      >
                        {item.isApprovedWaitingSign ? 'معتمد بانتظار التوقيع' : item.hasActiveRequest ? 'تم إرسال نموذج' : 'إرسال لاعتماد المشروع ⚡'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
