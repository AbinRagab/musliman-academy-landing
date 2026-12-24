/** Phase 4: Admissions & CRM (two queues, follow-ups, lead details, Add Lead). */
const phase4: Record<string, string> = {
  'Student Admissions': 'قبول الطلاب',
  'Teacher Training Applications': 'طلبات تدريب المعلمين',
  'Teacher training application': 'طلب تدريب معلمين',
  'Contact new families, book trials and enrol learners, with a clear next step for every open lead.':
    'تواصل مع الأسر الجديدة واحجز الحصص التجريبية وسجّل المتعلمين، مع خطوة تالية واضحة لكل عميل مفتوح.',
  'Review teacher training applications, contact applicants and record the next step.':
    'راجع طلبات تدريب المعلمين وتواصل مع المتقدمين وسجّل الخطوة التالية.',
  'No leads yet': 'لا يوجد عملاء بعد',
  'No applications yet': 'لا توجد طلبات بعد',
  'No leads match these filters': 'لا يوجد عملاء مطابقون لهذه الفلاتر',
  "Couldn't load this lead": 'تعذّر تحميل هذا العميل',
  'The link may be out of date, or you may not have access to this record.':
    'قد يكون الرابط قديمًا، أو قد لا تملك صلاحية الوصول إلى هذا السجل.',
  'Leads pages': 'صفحات العملاء',
  'Lead moved to {{status}}.': 'نُقل العميل إلى {{status}}.',
  "Couldn't load follow-ups. Other tasks are complete.": 'تعذّر تحميل المتابعات. باقي المهام مكتملة.',

  // Filters
  'Follow-up': 'المتابعة',
  'Any follow-up': 'أي متابعة',
  'Due today or overdue': 'مستحقة اليوم أو متأخرة',
  Everyone: 'الجميع',
  'Created from': 'تاريخ الإنشاء من',
  'Created to': 'تاريخ الإنشاء إلى',
  'Due today': 'مستحقة اليوم',

  // Follow-up dialog
  'Schedule Follow-up': 'جدولة متابعة',
  'Next follow-up (Cairo time)': 'المتابعة التالية (بتوقيت القاهرة)',
  'Suggested: two days from today at 10:00 Cairo time. You can change it.':
    'المقترح: بعد يومين من اليوم الساعة 10:00 بتوقيت القاهرة. يمكنك تغييره.',
  'Next step (required)': 'الخطوة التالية (مطلوبة)',
  'What will happen next, and who does it': 'ما الذي سيحدث بعد ذلك، ومن سيقوم به',
  'Scheduling a follow-up does not record a contact and does not change the status.':
    'جدولة المتابعة لا تسجّل تواصلًا ولا تغيّر الحالة.',
  'Choose the follow-up date and time.': 'اختر تاريخ المتابعة ووقتها.',
  'Describe the next step, for example "Call the parent about a trial time".':
    'صف الخطوة التالية، مثل «الاتصال بولي الأمر لتحديد موعد الحصة التجريبية».',
  'The follow-up could not be saved. Please try again.': 'تعذّر حفظ المتابعة. يُرجى المحاولة مرة أخرى.',

  // Add Lead
  'Full name (required)': 'الاسم الكامل (مطلوب)',
  'WhatsApp number': 'رقم واتساب',
  'Records with the same WhatsApp number or email': 'سجلات بنفس رقم واتساب أو البريد الإلكتروني',
  'A shared number can belong to a parent or a sibling. Open a record to check before adding a new one.':
    'قد يخص الرقم المشترك ولي أمر أو أخًا. افتح السجل للتحقق قبل إضافة سجل جديد.',
  'Not known yet': 'غير معروف بعد',
  'Learner age': 'عمر المتعلم',
  'Not chosen yet': 'لم يُحدَّد بعد',
  'How did they reach us?': 'كيف وصلوا إلينا؟',
  'First follow-up (Cairo time, optional)': 'أول متابعة (بتوقيت القاهرة، اختياري)',
  'Enter the full name.': 'أدخل الاسم الكامل.',
  'Enter a WhatsApp number or an email address.': 'أدخل رقم واتساب أو بريدًا إلكترونيًا.',
  'Enter a WhatsApp number with 7 to 15 digits, including the country code.':
    'أدخل رقم واتساب من 7 إلى 15 رقمًا، متضمنًا رمز الدولة.',
  'Choose a follow-up time in the future.': 'اختر موعد متابعة في المستقبل.',
  'Enter the age in years.': 'أدخل العمر بالسنوات.',
  'The lead could not be created. Nothing was saved. Please try again.':
    'تعذّر إنشاء العميل. لم يُحفظ أي شيء. يُرجى المحاولة مرة أخرى.',

  // Dialogs
  'Lost reason (required)': 'سبب الإغلاق (مطلوب)',
  'The assignment could not be saved. Please try again.': 'تعذّر حفظ الإسناد. يُرجى المحاولة مرة أخرى.',
  'The change could not be saved. Please try again.': 'تعذّر حفظ التغيير. يُرجى المحاولة مرة أخرى.',
  'The lead could not be updated. Please try again.': 'تعذّر تحديث العميل. يُرجى المحاولة مرة أخرى.',

  // Lead details
  'Next step': 'الخطوة التالية',
  'Next step:': 'الخطوة التالية:',
  'Follow up on {{date}} (Cairo time).': 'المتابعة في {{date}} (بتوقيت القاهرة).',
  'No follow-up is scheduled for this open lead.': 'لا توجد متابعة مجدولة لهذا العميل المفتوح.',
  'This lead is closed: {{reason}}': 'هذا العميل مغلق: {{reason}}',
  'no reason recorded': 'لم يُسجَّل سبب',
  'This lead is enrolled. Follow the learner from the student record.': 'هذا العميل مسجَّل. تابع المتعلم من سجل الطالب.',
  Stage: 'المرحلة',
  'Move to stage': 'النقل إلى مرحلة',
  Move: 'نقل',
  'Contact details': 'بيانات التواصل',
  'No contact recorded': 'لم يُسجَّل أي تواصل',
  '(recorded before contact logging; not verified)': '(سُجّل قبل بدء تسجيل التواصل؛ غير مؤكد)',
  "Couldn't load the activity history. The lead details above are complete.":
    'تعذّر تحميل سجل النشاط. بيانات العميل أعلاه مكتملة.',
  'Show {{count}} more ({{hidden}} not shown)': 'عرض {{count}} أخرى ({{hidden}} غير معروضة)',

  // Counts (Arabic forms in plurals.ts)
  '{{count}} filters applied': '{{count}} فلتر مطبّق',
  '{{count}} more hidden by filters': '{{count}} عميل آخر مخفي بالفلاتر',
  '{{count}} leads are hidden by the filters.': '{{count}} عميل مخفي بالفلاتر.',
  // Phase 4C: lead activity (P2-F2). Dates, times, zones and staff-written reasons are inserted as stored.
  'Lead created': 'إنشاء العميل',
  'Details updated': 'تحديث البيانات',
  'Status changed': 'تغيير الحالة',
  'Marked lost': 'تحديد كمغلق',
  'Owner assigned': 'إسناد المسؤول',
  'Teacher assigned': 'إسناد المعلم',
  'Note added': 'إضافة ملاحظة',
  'Follow-up scheduled': 'جدولة متابعة',
  'Trial booked': 'حجز حصة تجريبية',
  'Trial rescheduled': 'تغيير موعد الحصة التجريبية',
  'Trial teacher changed': 'تغيير معلم الحصة التجريبية',
  'Trial status changed': 'تغيير حالة الحصة التجريبية',
  'Enrolled as a student': 'التسجيل كطالب',
  'Classification changed': 'تغيير التصنيف',
  'Lead created from dashboard.': 'أُنشئ العميل من لوحة التحكم.',
  'Lead details updated.': 'حُدّثت بيانات العميل.',
  'Admissions owner updated.': 'حُدّث مسؤول القبول.',
  'Teacher assignment updated.': 'حُدّث إسناد المعلم.',
  'Lead converted to student from free trial.': 'تحوّل العميل إلى طالب بعد الحصة التجريبية.',
  'Free trial lead submitted from public website form.': 'وصل طلب حصة تجريبية من نموذج الموقع.',
  'Teacher training application submitted from public website form.': 'وصل طلب تدريب معلمين من نموذج الموقع.',
  'Trial took place.': 'عُقدت الحصة التجريبية.',
  'Free trial booked for {{date}} {{time}} ({{zone}}), {{count}} minutes.': 'حُجزت حصة تجريبية يوم {{date}} الساعة {{time}} ({{zone}})، لمدة {{count}} دقيقة.',
  'Trial moved from {{fromDate}} {{fromTime}} to {{toDate}} {{toTime}} ({{zone}}). Reason: {{reason}}': 'نُقلت الحصة التجريبية من {{fromDate}} {{fromTime}} إلى {{toDate}} {{toTime}} ({{zone}}). السبب: {{reason}}',
  'Trial moved from {{fromDate}} {{fromTime}} to {{toDate}} {{toTime}} ({{zone}}).': 'نُقلت الحصة التجريبية من {{fromDate}} {{fromTime}} إلى {{toDate}} {{toTime}} ({{zone}}).',
  'Trial cancelled: {{reason}}': 'أُلغيت الحصة التجريبية: {{reason}}',
  'Trial teacher changed: {{reason}}': 'تغيّر معلم الحصة التجريبية: {{reason}}',
  'Classified as Internal/Test: {{reason}}': 'صُنّف كداخلي/تجريبي: {{reason}}',
  'Classified as a regular lead: {{reason}}': 'صُنّف كعميل عادي: {{reason}}',
  'Lead moved from {{from}} to {{to}}.': 'نُقل العميل من {{from}} إلى {{to}}.',
  'Trial marked {{status}}.': 'حُدّدت الحصة التجريبية: {{status}}.',
};

export default phase4;
