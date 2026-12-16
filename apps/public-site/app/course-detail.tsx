import CourseChrome from './course-chrome';
import { teachers } from '../lib/catalog';
import { contact, teacherImage } from '../../../src/landing/data/siteData';
import { teacherFacts } from '../lib/teacher-profiles';
import type { Language } from '../lib/languages';
import Link from 'next/link';
import { ArrowRight, BookOpen, CalendarDays, Check, ChevronRight, GraduationCap, Laptop, MessageCircle, UserRound, UsersRound, Video, Wifi } from 'lucide-react';
import { courseBookingHref, courseContent } from '../lib/course-content';
import { courses, direction, labels, localizedPath, text, siteUrl } from '../lib/catalog';
import { organizationReference } from '../lib/brand';
import './course-detail.css';
const ui: Record<string,string[]> = {
 en:['Online · Live classes','Overview','Curriculum','How it works','FAQs','All levels','1-to-1 online','Children & adults','Flexible schedule','Start with a free trial','Related programs','What you will need','Device with camera','Stable internet','Quiet learning space','Your journey, in four simple steps','Your next chapter starts with one lesson.','Questions? Talk to us on WhatsApp','This program'],
 ar:['أونلاين · حصص مباشرة','نظرة عامة','المحتوى التعليمي','كيف تتعلم','الأسئلة','كل المستويات','تعليم فردي أونلاين','أطفال وبالغون','مواعيد مرنة','ابدأ بحصة تجريبية مجانية','برامج مرتبطة','ما تحتاج إليه','جهاز بكاميرا','إنترنت مستقر','مكان هادئ للتعلم','رحلتك في أربع خطوات بسيطة','خطوتك القادمة تبدأ بحصة واحدة.','لديك أسئلة؟ تواصل عبر واتساب','هذا البرنامج'],
 es:['Online · Clases en directo','Resumen','Contenido','Cómo funciona','Preguntas','Todos los niveles','Clases individuales online','Niños y adultos','Horario flexible','Empieza con una prueba gratuita','Programas relacionados','Qué necesitas','Dispositivo con cámara','Internet estable','Un lugar tranquilo','Tu camino en cuatro pasos','Tu próximo capítulo empieza con una clase.','¿Preguntas? Escríbenos por WhatsApp','Este programa'],
 de:['Online · Live-Unterricht','Überblick','Lerninhalte','Ablauf','Fragen','Alle Niveaus','Online-Einzelunterricht','Kinder und Erwachsene','Flexible Zeiten','Mit einer kostenlosen Probestunde starten','Ähnliche Programme','Was du brauchst','Gerät mit Kamera','Stabiles Internet','Ruhiger Lernplatz','Dein Weg in vier Schritten','Dein nächstes Kapitel beginnt mit einer Lektion.','Fragen? Schreib uns auf WhatsApp','Dieses Programm'],
 it:['Online · Lezioni dal vivo','Panoramica','Contenuti','Come funziona','Domande','Tutti i livelli','Lezioni individuali online','Bambini e adulti','Orari flessibili','Inizia con una prova gratuita','Programmi correlati','Cosa serve','Dispositivo con videocamera','Internet stabile','Un luogo tranquillo','Il tuo percorso in quattro passi','Il prossimo capitolo inizia con una lezione.','Domande? Scrivici su WhatsApp','Questo programma'],
 ur:['آن لائن · براہ راست کلاسیں','تعارف','نصاب','طریقۂ تعلیم','سوالات','تمام سطحیں','انفرادی آن لائن تعلیم','بچے اور بڑے','لچکدار اوقات','مفت آزمائشی کلاس سے آغاز کریں','متعلقہ پروگرام','آپ کو کیا چاہیے','کیمرے والا آلہ','مستحکم انٹرنیٹ','پرسکون جگہ','چار آسان مراحل میں آپ کا سفر','آپ کا اگلا باب ایک سبق سے شروع ہوتا ہے۔','سوالات؟ واٹس ایپ پر رابطہ کریں','یہ پروگرام'],
 tr:['Online · Canlı dersler','Genel bakış','İçerik','Nasıl işler','Sorular','Tüm seviyeler','Online bire bir','Çocuklar ve yetişkinler','Esnek saatler','Ücretsiz deneme ile başlayın','İlgili programlar','İhtiyacınız olanlar','Kameralı cihaz','Kararlı internet','Sessiz öğrenme alanı','Dört adımda öğrenme yolculuğunuz','Bir sonraki bölümünüz bir dersle başlar.','Sorularınız mı var? WhatsApp üzerinden yazın','Bu program']
};
export default function CourseDetail({lang, courseKey}:{lang:string; courseKey:string}) {
 const copy=courseContent(courseKey,lang)!;const l=labels[lang],u=ui[lang];
 const combined=courseKey==='quranTajweed',training=courseKey==='teacherTraining';
 const programKey=combined ? 'quranReading' : courseKey;
 const path=`programs/${courses.find(course=>course.key===courseKey)?.slug || 'teacher-training'}`;
 const bookLabel=training ? text(lang,'training.cta') : l[3];
 const bookHref=courseBookingHref(lang,courseKey);
 const whatsappHref=`https://wa.me/${contact.whatsappNumber}?text=${encodeURIComponent(`${copy.title}: ${bookLabel}`)}`;
 const icons=[GraduationCap,UserRound,UsersRound,CalendarDays];
 const featureDescriptions=[copy.audience[0],text(lang,'about.benefits.oneOnOne.text'),copy.audience[2],text(lang,'about.benefits.flexibleSchedule.text')];
 const features=copy.features || featureDescriptions.map((description,i)=>({title:u[i+5],text:description}));
 const related=courses.filter(p=>p.key!==programKey && (copy.related || ['quranReading','arabicLanguage','quranMemorization','islamicStudies']).includes(p.key)).slice(0,3);
 const journey=copy.journey || ['freeTrial','findPlan','setSchedule','startLearning'].map(key=>({title:text(lang,`how.steps.${key}.title`),text:text(lang,`how.steps.${key}.text`)}));
 const trialPoints=copy.cta?.points || ['personalizedPlan','flexibleSchedule','progressTracking'].map(key=>({title:text(lang,`about.benefits.${key}.title`),text:text(lang,`about.benefits.${key}.text`)}));
 const crumbs={'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[{'@type':'ListItem',position:1,name:l[0],item:siteUrl+localizedPath(lang)},{'@type':'ListItem',position:2,name:l[1],item:`${siteUrl}/${lang}/programs`},{'@type':'ListItem',position:3,name:copy.title,item:`${siteUrl}/${lang}/${path}`}]};
 const booking=<Link className="course-button" href={bookHref}>{bookLabel}<ArrowRight size={18}/></Link>;
 return <div className="course-page" lang={lang} dir={direction(lang)}>
 <CourseChrome lang={lang} path={path}/>
 <main>
 <nav className="course-wrap course-breadcrumb"><Link href={localizedPath(lang)}>{l[0]}</Link> / <Link href={`/${lang}/programs`}>{l[1]}</Link> / {copy.title}</nav>
 <section className="course-hero"><div className="course-wrap course-hero-grid"><div><span className="course-live"><Video size={16}/>{copy.badge || u[0]}</span><p className="course-eyebrow">{copy.eyebrow || text(lang,`programs.items.${programKey}.title`)}</p><h1>{copy.title}</h1><p className="course-lead">{copy.intro}</p><div className="course-hero-actions">{booking}<a className="course-button course-button-outline" href="#course-curriculum">{u[2]}<BookOpen size={18}/></a></div></div><div className="course-hero-image"><div className="course-arch"/><img src={copy.image || courses.find(course=>course.key===programKey)!.image} alt={copy.imageAlt || text(lang,`programs.items.${programKey}.title`)}/><span className="course-motto">Musliman<br/>Academy</span></div></div></section>
 <div className="course-wrap"><div className="course-features">{features.map((feature,i)=>{const Icon=icons[i];return <div key={feature.title}><span className="course-icon"><Icon size={25}/></span><div><strong>{feature.title}</strong><p>{feature.text}</p></div></div>;})}</div>
 <div className="course-columns"><article className="course-panel"><nav className="course-tabs">{[u[1],u[2],u[3],u[4]].map((name,i)=><a key={name} href={['#course-overview','#course-curriculum','#course-steps','#course-faq'][i]}>{name}</a>)}</nav>
 <section id="course-overview"><h2>{copy.lessonsTitle}</h2><p>{copy.lessons}</p><div className="course-outcomes"><h3>{copy.learnTitle}</h3><ul>{copy.learn.map(item=><li key={item}><Check size={17}/>{item}</li>)}</ul></div></section>
 {copy.outcomes&&<section id="course-outcomes"><h2>{copy.outcomesTitle}</h2>{copy.outcomesIntro&&<p>{copy.outcomesIntro}</p>}<ol className="course-outcome-list">{copy.outcomes.map(item=><li key={item}>{item}</li>)}</ol></section>}
 <section id="course-curriculum"><h2>{u[2]}</h2>{copy.curriculum ? <>{copy.curriculum.map((module,i)=><details className="course-accordion" key={module.title} open={i===0}><summary><span className="course-number">{String(i+1).padStart(2,'0')}</span>{module.title}<ChevronRight size={17}/></summary><ul>{module.topics.map(topic=><li key={topic}>{topic}</li>)}</ul></details>)}{copy.planNote&&<p>{copy.planNote}</p>}</> : copy.learn.map((item,i)=><details className="course-accordion" key={item} open={i===0}><summary><span className="course-number">{String(i+1).padStart(2,'0')}</span>{item}<ChevronRight size={17}/></summary><p>{i===0?copy.requirements:copy.lessons}</p></details>)}</section>
 <section><h2>{copy.audienceTitle}</h2><div className="course-mini-grid">{copy.audience.map((item,i)=><div key={item}>{i===0?<UserRound/>:i===1?<UsersRound/>:<GraduationCap/>}<p>{item}</p></div>)}</div></section>
 {copy.guide&&<section><h2>{copy.guide.title}</h2><p>{copy.guide.text}</p><div className="course-guide">{copy.guide.items.map(item=>item.slug ? <Link href={`/${lang}/programs/${item.slug}`} key={item.title}><span><strong>{item.title}</strong><small>{item.text}</small></span><ChevronRight size={18}/></Link> : <div className="course-guide-current" key={item.title}><span><strong>{item.title}</strong><small>{item.text}</small></span><em>{u[18]}</em></div>)}</div></section>}
 <section><h2>{copy.requirementsTitle}</h2><p>{copy.requirements}</p></section>
 <section><h2>{u[11]}</h2><div className="course-mini-grid">{[Laptop,Wifi,BookOpen].map((Icon,i)=><div key={u[i+12]}><Icon/><strong>{u[i+12]}</strong></div>)}</div></section></article>
 <aside className="course-sidebar"><div className="course-trial"><h2>{copy.cta?.title || u[9]}</h2><p>{copy.cta?.text || l[8]}</p><div className="course-trial-inner">{trialPoints.map((point,i)=>{const Icon=[UserRound,CalendarDays,GraduationCap][i];return <div className="course-trial-feature" key={point.title}><span className="course-icon"><Icon/></span><div><strong>{point.title}</strong><p>{point.text}</p></div></div>;})}{booking}</div><a className="course-whatsapp" href={whatsappHref} target="_blank" rel="noreferrer"><MessageCircle/>{u[17]}<ChevronRight size={16}/></a></div>
 <div className="course-related"><h3>{u[10]}</h3>{related.map(p=><Link href={`/${lang}/programs/${p.slug}`} key={p.key}><img src={p.image} alt=""/><span><strong>{text(lang,`programs.items.${p.key}.title`)}</strong><small>{text(lang,`programs.items.${p.key}.text`)}</small></span><ChevronRight size={18}/></Link>)}</div></aside></div>
 </div>{(courseKey==='quranReading'||combined)&&<section className="course-wrap course-teachers"><h2>{l[2]}</h2><div>{teachers.filter(teacher=>teacher.photo&&teacher.specializations.includes('quranReading')).map(teacher=>{const facts=teacherFacts(lang as Language,teacher);return <Link href={`/${lang}/teachers/${teacher.id}`} key={teacher.id}><img src={teacherImage(teacher)} alt={facts.name} width={170} height={190}/><span><strong>{facts.name}</strong><p>{facts.specialization}</p><small>{facts.languageNames.join(' · ')} · {facts.experience}</small></span></Link>})}</div></section>}<section id="course-steps" className="course-journey"><div className="course-wrap"><h2>{copy.journeyTitle || u[15]}</h2><div className="course-step-grid">{journey.map((step,i)=><div key={step.title}><span>{i+1}</span><h3>{step.title}</h3><p>{step.text}</p></div>)}</div></div></section>
 <section id="course-faq" className="course-wrap course-faq"><h2>{copy.faqTitle}</h2><div>{copy.faq.map(([q,a])=><details key={q}><summary>{q}<span aria-hidden="true">+</span></summary><p>{a}</p></details>)}</div></section>
 <section className="course-bottom-cta"><h2>{copy.cta?.closingTitle || u[16]}</h2><p>{copy.intro}</p>{booking}</section>
 </main>
 <CourseChrome lang={lang} path={path} footer/>
 {/* Quran Reading describes the course only where its copy has been revised (English so far). */}
 {(courseKey!=='quranReading'||lang==='en')&&<script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify({'@context':'https://schema.org','@type':'Course',name:copy.title,description:copy.intro,inLanguage:lang,url:`${siteUrl}/${lang}/${path}`,provider:organizationReference}).replace(/</g,'\\u003c')}}/>}
 <script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify(crumbs).replace(/</g,'\\u003c')}}/></div>;
}
