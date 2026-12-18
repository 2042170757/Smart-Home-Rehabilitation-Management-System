import { useId, useState, type FormEvent } from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from './ui/Button';
import { errorMessage } from '../services/http';
import type { Patient, ProfilePayload, Sex } from '../types/auth';

interface ProfileFormProps {
  initial: Patient;
  onSave: (payload: ProfilePayload) => Promise<void>;
  submitLabel?: string;
  disabled?: boolean;
}

const inputClass =
  'w-full h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors';
const textareaClass =
  'w-full min-h-[100px] rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors leading-relaxed';

export function ProfileForm({ initial, onSave, submitLabel = '保存档案', disabled = false }: ProfileFormProps) {
  const uid = useId();
  const [name, setName] = useState(initial.name || '');
  const [sex, setSex] = useState<Sex | ''>(initial.sex || '');
  const [birthDate, setBirthDate] = useState(initial.birth_date || '');
  const [contact, setContact] = useState(initial.contact || '');
  const [address, setAddress] = useState(initial.address || '');
  const [emergencyContact, setEmergencyContact] = useState(initial.emergency_contact || '');
  const [healthSummary, setHealthSummary] = useState(initial.health_summary || '');
  const [rehabPrecautions, setRehabPrecautions] = useState(initial.rehab_precautions || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!name.trim()) return setError('请填写患者姓名');
    if (!sex) return setError('请选择性别');
    if (!birthDate) return setError('请填写出生日期');
    if (!contact.trim()) return setError('请填写联系方式');
    if (healthSummary.trim().length > 1000) return setError('健康概况不能超过 1000 个字符');
    if (rehabPrecautions.trim().length > 1000) return setError('康复注意事项不能超过 1000 个字符');
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        sex,
        birth_date: birthDate,
        contact: contact.trim(),
        address: address.trim() || null,
        emergency_contact: emergencyContact.trim() || null,
        health_summary: healthSummary.trim(),
        rehab_precautions: rehabPrecautions.trim(),
      });
    } catch (err) {
      setError(errorMessage(err, '保存失败，请检查填写内容后重试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor={`${uid}-name`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            患者姓名 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <input id={`${uid}-name`} name="name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} placeholder="请填写患者姓名" maxLength={30} autoComplete="name" />
        </div>
        <div>
          <label htmlFor={`${uid}-sex`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            性别 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <select id={`${uid}-sex`} name="sex" value={sex} onChange={(e) => setSex(e.target.value as Sex | '')} className={inputClass}>
            <option value="">请选择</option>
            <option value="male">男</option>
            <option value="female">女</option>
            <option value="other">其他</option>
          </select>
        </div>
        <div>
          <label htmlFor={`${uid}-birth`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            出生日期 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <input id={`${uid}-birth`} name="birth_date" type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} className={inputClass} max="2100-12-31" />
        </div>
        <div>
          <label htmlFor={`${uid}-contact`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            联系方式 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <input id={`${uid}-contact`} name="contact" value={contact} onChange={(e) => setContact(e.target.value)} className={inputClass} placeholder="手机号或便于联系的方式（演示请用合成号码）" maxLength={50} autoComplete="tel" />
        </div>
        <div>
          <label htmlFor={`${uid}-address`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            居住地址（选填）
          </label>
          <input id={`${uid}-address`} name="address" value={address} onChange={(e) => setAddress(e.target.value)} className={inputClass} placeholder="用于上门康复服务的联系地址" maxLength={200} autoComplete="street-address" />
        </div>
        <div>
          <label htmlFor={`${uid}-emergency`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            紧急联系人（选填）
          </label>
          <input id={`${uid}-emergency`} name="emergency_contact" value={emergencyContact} onChange={(e) => setEmergencyContact(e.target.value)} className={inputClass} placeholder="姓名与电话（演示请用合成信息）" maxLength={60} />
        </div>
      </div>

      <div>
        <label htmlFor={`${uid}-health`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
          健康概况 <span className="text-[var(--color-danger)]">*</span>
        </label>
        <textarea id={`${uid}-health`} name="health_summary" value={healthSummary} onChange={(e) => setHealthSummary(e.target.value)} className={textareaClass} placeholder="当前功能情况、主要困难、康复目标等；由患者/家属填写，医护也可补充。" maxLength={1000} />
        <div className="mt-1 text-[11px] text-[var(--text-muted)] text-right">{healthSummary.length}/1000</div>
      </div>

      <div>
        <label htmlFor={`${uid}-precautions`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
          康复注意事项 <span className="text-[var(--color-danger)]">*</span>
        </label>
        <textarea id={`${uid}-precautions`} name="rehab_precautions" value={rehabPrecautions} onChange={(e) => setRehabPrecautions(e.target.value)} className={textareaClass} placeholder="训练时需注意的风险、禁忌或紧急处理方式；确实没有请填写“无”。" maxLength={1000} />
        <div className="mt-1 text-[11px] text-[var(--text-muted)] text-right">{rehabPrecautions.length}/1000</div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3 py-2.5 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-3 pt-1">
        <Button type="submit" loading={saving} disabled={disabled} size="md">
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export default ProfileForm;
