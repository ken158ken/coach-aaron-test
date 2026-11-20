-- =====================================================================
-- 雲端 Supabase 的 public schema(只有結構,沒有任何資料)
-- 來源:supabase-full-schema-20261121.sql(主 session 20261121 以 pg_dump --schema-only --no-owner --no-privileges 匯出)
-- 由 dev/scripts/extract-cloud-schema.sh 擷取 public 部分;auth/storage/realtime 等內部 schema 不收錄。
-- 雲端:PostgreSQL 17.6、TimeZone=UTC、collation en_US.UTF-8(主 session 實測)。
-- 依賴(由 00-supabase-stubs.sql 提供):auth.uid()/auth.email()(policy 與 is_admin() 用)、auth.users(id)(users.auth_id 外鍵)。
-- =====================================================================
--
-- PostgreSQL database dump
--


-- Dumped from database version 18.7 (Debian 18.7-1.pgdg13+5)
-- Dumped by pg_dump version 18.7 (Debian 18.7-1.pgdg13+5)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--



--
-- Name: is_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_whitelist
    WHERE email = auth.email()
    AND is_active = true
  );
$$;


--
-- Name: is_admin(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin(check_email text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.admin_whitelist 
    WHERE email = check_email AND is_active = TRUE
  );
END;
$$;


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;


--
-- Name: touch_conversation_last_message(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.touch_conversation_last_message() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE chat_conversations
  SET last_message_at = NEW.created_at
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;


--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: admin_whitelist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_whitelist (
    whitelist_id integer NOT NULL,
    email character varying(255),
    phone_number character varying(20),
    added_by integer,
    note text,
    is_active boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    display_name character varying(50) DEFAULT ''::character varying,
    CONSTRAINT email_or_phone CHECK (((email IS NOT NULL) OR (phone_number IS NOT NULL)))
);


--
-- Name: COLUMN admin_whitelist.display_name; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.admin_whitelist.display_name IS '客戶面顯示名稱（如：Aaron 教練、小恩・網站管理員）';


--
-- Name: admin_whitelist_whitelist_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_whitelist_whitelist_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_whitelist_whitelist_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_whitelist_whitelist_id_seq OWNED BY public.admin_whitelist.whitelist_id;


--
-- Name: article_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_comments (
    comment_id integer NOT NULL,
    article_id integer NOT NULL,
    user_id integer NOT NULL,
    parent_comment_id integer,
    content text NOT NULL,
    is_visible boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    deleted_at timestamp without time zone
);


--
-- Name: article_comments_comment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.article_comments_comment_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: article_comments_comment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.article_comments_comment_id_seq OWNED BY public.article_comments.comment_id;


--
-- Name: article_ratings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_ratings (
    rating_id integer NOT NULL,
    article_id integer NOT NULL,
    user_id integer NOT NULL,
    rating integer NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT article_ratings_rating_check CHECK (((rating >= 1) AND (rating <= 5)))
);


--
-- Name: article_ratings_rating_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.article_ratings_rating_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: article_ratings_rating_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.article_ratings_rating_id_seq OWNED BY public.article_ratings.rating_id;


--
-- Name: articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.articles (
    article_id integer NOT NULL,
    author_id integer,
    article_title character varying(255) NOT NULL,
    article_slug character varying(255),
    article_description character varying(500),
    article_content text,
    article_thumbnail_url text,
    article_keywords text,
    article_category text,
    status character varying(20) DEFAULT 'draft'::character varying,
    view_count integer DEFAULT 0,
    rating_average numeric(3,2) DEFAULT 0,
    rating_count integer DEFAULT 0,
    comment_count integer DEFAULT 0,
    is_featured boolean DEFAULT false,
    published_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    deleted_at timestamp without time zone,
    article_banner_url text,
    article_title_en character varying(255),
    article_description_en character varying(500),
    article_content_en text,
    article_keywords_en text,
    article_category_en text,
    answer_summary text,
    answer_summary_en text,
    key_points jsonb,
    key_points_en jsonb,
    faq jsonb,
    faq_en jsonb,
    related_article_ids jsonb,
    related_course_id integer,
    CONSTRAINT articles_status_check CHECK (((status)::text = ANY (ARRAY[('draft'::character varying)::text, ('published'::character varying)::text, ('archived'::character varying)::text])))
);


--
-- Name: COLUMN articles.article_keywords; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.articles.article_keywords IS '文章關鍵字，逗號分隔';


--
-- Name: COLUMN articles.article_category; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.articles.article_category IS '文章分類，逗號分隔';


--
-- Name: COLUMN articles.article_banner_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.articles.article_banner_url IS '內頁頂部全寬橫幅圖片（Cloudinary URL），縮圖 article_thumbnail_url 用於列表卡片';


--
-- Name: COLUMN articles.answer_summary; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.articles.answer_summary IS 'AEO：一句話直接回答本文主題（≤ 300 字純文字），供 AI 摘要與 meta description 引用';


--
-- Name: COLUMN articles.faq; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.articles.faq IS 'AEO：[{question,answer}] 純文字，前端轉 FAQPage JSON-LD；≤ 10 題';


--
-- Name: articles_article_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.articles_article_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: articles_article_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.articles_article_id_seq OWNED BY public.articles.article_id;


--
-- Name: bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bookings (
    id integer NOT NULL,
    coach_id integer NOT NULL,
    user_id integer NOT NULL,
    course_id integer,
    start_at timestamp with time zone NOT NULL,
    end_at timestamp with time zone NOT NULL,
    status character varying(15) DEFAULT 'pending'::character varying NOT NULL,
    user_note text DEFAULT ''::text,
    coach_note text DEFAULT ''::text,
    contact_email character varying(200) DEFAULT ''::character varying,
    contact_phone character varying(30) DEFAULT ''::character varying,
    google_event_id character varying(255),
    confirmed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    rejected_at timestamp with time zone,
    cancelled_by character varying(10),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bookings_cancelled_by_check CHECK (((cancelled_by)::text = ANY (ARRAY[('user'::character varying)::text, ('coach'::character varying)::text, ('admin'::character varying)::text]))),
    CONSTRAINT bookings_check CHECK ((end_at > start_at)),
    CONSTRAINT bookings_status_check CHECK (((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('confirmed'::character varying)::text, ('rejected'::character varying)::text, ('cancelled'::character varying)::text, ('completed'::character varying)::text])))
);


--
-- Name: bookings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bookings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: bookings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.bookings_id_seq OWNED BY public.bookings.id;


--
-- Name: chat_conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    type character varying(10) NOT NULL,
    title character varying(200) DEFAULT ''::character varying NOT NULL,
    created_by integer NOT NULL,
    last_message_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_conversations_type_check CHECK (((type)::text = ANY (ARRAY[('dm'::character varying)::text, ('group'::character varying)::text])))
);


--
-- Name: chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_messages (
    id integer NOT NULL,
    conversation_id uuid NOT NULL,
    sender_id integer NOT NULL,
    content text DEFAULT ''::text,
    image_url text,
    image_path text,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    message_type character varying(20) DEFAULT 'user'::character varying NOT NULL,
    CONSTRAINT chat_messages_check CHECK (((content <> ''::text) OR (image_url IS NOT NULL))),
    CONSTRAINT chat_messages_message_type_check CHECK (((message_type)::text = ANY (ARRAY[('user'::character varying)::text, ('system'::character varying)::text])))
);


--
-- Name: chat_messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.chat_messages_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: chat_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.chat_messages_id_seq OWNED BY public.chat_messages.id;


--
-- Name: chat_participants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_participants (
    id integer NOT NULL,
    conversation_id uuid NOT NULL,
    user_id integer NOT NULL,
    role character varying(10) DEFAULT 'member'::character varying NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    last_read_at timestamp with time zone DEFAULT now() NOT NULL,
    left_at timestamp with time zone,
    CONSTRAINT chat_participants_role_check CHECK (((role)::text = ANY (ARRAY[('member'::character varying)::text, ('admin'::character varying)::text])))
);


--
-- Name: chat_participants_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.chat_participants_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: chat_participants_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.chat_participants_id_seq OWNED BY public.chat_participants.id;


--
-- Name: coach_availability_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coach_availability_rules (
    id integer NOT NULL,
    coach_id integer NOT NULL,
    weekday integer NOT NULL,
    start_time time without time zone NOT NULL,
    end_time time without time zone NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT coach_availability_rules_check CHECK ((end_time > start_time)),
    CONSTRAINT coach_availability_rules_weekday_check CHECK (((weekday >= 0) AND (weekday <= 6)))
);


--
-- Name: coach_availability_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.coach_availability_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: coach_availability_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.coach_availability_rules_id_seq OWNED BY public.coach_availability_rules.id;


--
-- Name: coach_profile; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coach_profile (
    id integer NOT NULL,
    user_id integer NOT NULL,
    display_name character varying(100) DEFAULT 'Aaron 教練'::character varying NOT NULL,
    google_calendar_id character varying(200) DEFAULT 'primary'::character varying NOT NULL,
    google_refresh_token text,
    timezone character varying(50) DEFAULT 'Asia/Taipei'::character varying NOT NULL,
    default_slot_minutes integer DEFAULT 30 NOT NULL,
    buffer_minutes integer DEFAULT 10 NOT NULL,
    booking_notice_hours integer DEFAULT 24 NOT NULL,
    booking_window_days integer DEFAULT 30 NOT NULL,
    cancellation_hours integer DEFAULT 24 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: coach_profile_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.coach_profile_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: coach_profile_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.coach_profile_id_seq OWNED BY public.coach_profile.id;


--
-- Name: coach_time_off; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coach_time_off (
    id integer NOT NULL,
    coach_id integer NOT NULL,
    start_at timestamp with time zone NOT NULL,
    end_at timestamp with time zone NOT NULL,
    reason character varying(200) DEFAULT ''::character varying,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT coach_time_off_check CHECK ((end_at > start_at))
);


--
-- Name: coach_time_off_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.coach_time_off_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: coach_time_off_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.coach_time_off_id_seq OWNED BY public.coach_time_off.id;


--
-- Name: content_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_templates (
    template_id integer NOT NULL,
    content_key character varying(100) NOT NULL,
    template_name character varying(200) NOT NULL,
    template_value text DEFAULT ''::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: content_templates_template_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.content_templates_template_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: content_templates_template_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.content_templates_template_id_seq OWNED BY public.content_templates.template_id;


--
-- Name: course_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.course_reviews (
    review_id integer NOT NULL,
    user_id integer NOT NULL,
    course_id integer NOT NULL,
    user_course_id integer NOT NULL,
    rating integer NOT NULL,
    comment text,
    is_visible boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    deleted_at timestamp without time zone,
    CONSTRAINT course_reviews_rating_check CHECK (((rating >= 1) AND (rating <= 5)))
);


--
-- Name: course_reviews_review_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.course_reviews_review_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: course_reviews_review_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.course_reviews_review_id_seq OWNED BY public.course_reviews.review_id;


--
-- Name: courses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.courses (
    course_id integer NOT NULL,
    course_title character varying(255) NOT NULL,
    course_slug character varying(255),
    course_description character varying(1000),
    course_content text,
    course_video_url text,
    course_thumbnail_url text,
    course_keywords text,
    course_category text,
    price numeric(10,2) NOT NULL,
    currency character varying(3) DEFAULT 'TWD'::character varying,
    access_duration_days integer,
    status character varying(20) DEFAULT 'draft'::character varying,
    total_enrolled integer DEFAULT 0,
    rating_average numeric(3,2) DEFAULT 0,
    rating_count integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    deleted_at timestamp without time zone,
    course_level character varying(50) DEFAULT 'beginner'::character varying,
    lessons_count integer DEFAULT 0,
    course_banner_url text,
    course_title_en character varying(255),
    course_description_en character varying(500),
    course_content_en text,
    course_keywords_en text,
    course_category_en text,
    seo_title character varying(70),
    seo_description character varying(320),
    seo_keywords text,
    seo_title_en character varying(70),
    seo_description_en character varying(320),
    seo_keywords_en text,
    answer_summary text,
    answer_summary_en text,
    key_points jsonb,
    key_points_en jsonb,
    faq jsonb,
    faq_en jsonb,
    related_article_ids jsonb,
    CONSTRAINT courses_status_check CHECK (((status)::text = ANY (ARRAY[('draft'::character varying)::text, ('published'::character varying)::text, ('archived'::character varying)::text])))
);


--
-- Name: COLUMN courses.course_keywords; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.course_keywords IS '課程關鍵字，逗號分隔';


--
-- Name: COLUMN courses.course_category; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.course_category IS '課程分類，逗號分隔';


--
-- Name: COLUMN courses.course_level; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.course_level IS '課程難度: beginner, intermediate, advanced';


--
-- Name: COLUMN courses.lessons_count; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.lessons_count IS '課程包含的課堂數';


--
-- Name: COLUMN courses.course_banner_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.course_banner_url IS '內頁頂部全寬橫幅圖片（Cloudinary URL），縮圖 course_thumbnail_url 用於列表卡片';


--
-- Name: COLUMN courses.seo_title; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.seo_title IS 'SEO 專用標題（<title>/og:title 用；NULL 時 fallback course_title）';


--
-- Name: COLUMN courses.seo_description; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.seo_description IS 'SEO 專用描述（meta description 用；NULL 時 fallback course_description）';


--
-- Name: COLUMN courses.seo_keywords; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.seo_keywords IS 'SEO 專用關鍵字（逗號分隔；NULL 時 fallback course_keywords）';


--
-- Name: COLUMN courses.seo_title_en; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.seo_title_en IS 'SEO title (English)';


--
-- Name: COLUMN courses.seo_description_en; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.seo_description_en IS 'SEO description (English)';


--
-- Name: COLUMN courses.seo_keywords_en; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.seo_keywords_en IS 'SEO keywords (English, comma-separated)';


--
-- Name: COLUMN courses.answer_summary; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.courses.answer_summary IS 'AEO：一句話說明這門課解決什麼問題（≤ 300 字純文字）';


--
-- Name: courses_course_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.courses_course_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: courses_course_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.courses_course_id_seq OWNED BY public.courses.course_id;


--
-- Name: feedback_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_images (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    file_path text NOT NULL,
    original_name text DEFAULT ''::text NOT NULL,
    mime_type text DEFAULT ''::text NOT NULL,
    size integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: feedback_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    thread_id uuid NOT NULL,
    author_role text NOT NULL,
    author_user_id integer,
    content text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT feedback_messages_author_role_check CHECK ((author_role = ANY (ARRAY['developer'::text, 'coach'::text])))
);


--
-- Name: feedback_threads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id integer NOT NULL,
    title text NOT NULL,
    status text DEFAULT 'waiting_coach'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT feedback_threads_status_check CHECK ((status = ANY (ARRAY['waiting_developer'::text, 'waiting_coach'::text, 'in_progress'::text, 'resolved'::text])))
);


--
-- Name: gallery_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gallery_config (
    id integer DEFAULT 1 NOT NULL,
    is_published boolean DEFAULT true NOT NULL,
    CONSTRAINT gallery_config_single_row CHECK ((id = 1))
);


--
-- Name: gallery_slides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gallery_slides (
    id integer NOT NULL,
    image_url text NOT NULL,
    caption character varying(200) DEFAULT ''::character varying,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    caption_en text
);


--
-- Name: gallery_slides_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.gallery_slides_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: gallery_slides_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.gallery_slides_id_seq OWNED BY public.gallery_slides.id;


--
-- Name: homepage_banners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.homepage_banners (
    banner_id integer NOT NULL,
    banner_type character varying(30) DEFAULT 'title_subtitle'::character varying NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    title_config jsonb,
    subtitle_config jsonb,
    slides jsonb DEFAULT '[]'::jsonb,
    swiper_config jsonb DEFAULT '{"loop": true, "delay": 4000, "effect": "fade", "autoplay": true}'::jsonb,
    background_url character varying(500),
    background_color character varying(50) DEFAULT 'transparent'::character varying,
    min_height character varying(20) DEFAULT '400px'::character varying,
    admin_note character varying(200) DEFAULT ''::character varying,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: homepage_banners_banner_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.homepage_banners_banner_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: homepage_banners_banner_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.homepage_banners_banner_id_seq OWNED BY public.homepage_banners.banner_id;


--
-- Name: lesson_videos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lesson_videos (
    id integer NOT NULL,
    title text NOT NULL,
    title_en text,
    description text,
    description_en text,
    provider text DEFAULT 'loom'::text NOT NULL,
    loom_id text NOT NULL,
    loom_url text NOT NULL,
    thumbnail_url text,
    category text,
    category_en text,
    keywords text,
    duration_seconds integer,
    transcript jsonb,
    transcript_lang text DEFAULT 'zh-TW'::text,
    is_published boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    view_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT lesson_videos_provider_check CHECK ((provider = 'loom'::text))
);


--
-- Name: lesson_videos_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lesson_videos_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lesson_videos_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lesson_videos_id_seq OWNED BY public.lesson_videos.id;


--
-- Name: lp_leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_leads (
    id bigint NOT NULL,
    project_id bigint,
    project_slug character varying(255),
    project_name character varying(255),
    name character varying(60) NOT NULL,
    phone character varying(40) NOT NULL,
    email character varying(254),
    line_id character varying(100),
    instagram character varying(100),
    answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    status character varying(32) DEFAULT 'new'::character varying NOT NULL,
    coach_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT lp_leads_status_chk CHECK (((status)::text = ANY (ARRAY[('new'::character varying)::text, ('contacted'::character varying)::text, ('booked'::character varying)::text, ('closed'::character varying)::text, ('spam'::character varying)::text])))
);


--
-- Name: TABLE lp_leads; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_leads IS 'Landing Page 表單報名（不自動過期，需人工處理）';


--
-- Name: COLUMN lp_leads.answers; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_leads.answers IS '完整逐題答案 JSON，key 為題目文字';


--
-- Name: COLUMN lp_leads.summary; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_leads.summary IS '逐行摘要，教練端直接閱讀用';


--
-- Name: lp_leads_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_leads_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_leads_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_leads_id_seq OWNED BY public.lp_leads.id;


--
-- Name: lp_project_field_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_project_field_values (
    id bigint NOT NULL,
    project_id bigint NOT NULL,
    field_id bigint NOT NULL,
    value_text text,
    value_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    cloudinary_url text,
    cloudinary_public_id text,
    sort_order integer DEFAULT 0 NOT NULL,
    updated_by character varying(128),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE lp_project_field_values; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_project_field_values IS '專案欄位覆寫值，只存與模板預設不同的欄位';


--
-- Name: COLUMN lp_project_field_values.cloudinary_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_project_field_values.cloudinary_url IS 'Cloudinary 圖片/影片 URL，禁止存二進位';


--
-- Name: COLUMN lp_project_field_values.cloudinary_public_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_project_field_values.cloudinary_public_id IS 'Cloudinary public_id，供刪除/替換管理用';


--
-- Name: lp_project_field_values_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_project_field_values_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_project_field_values_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_project_field_values_id_seq OWNED BY public.lp_project_field_values.id;


--
-- Name: lp_projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_projects (
    id bigint NOT NULL,
    template_id bigint NOT NULL,
    project_code character varying(64) NOT NULL,
    project_name character varying(255) NOT NULL,
    customer_name character varying(255),
    course_id bigint,
    locale character varying(16) DEFAULT 'zh-Hant'::character varying NOT NULL,
    hero_image_url text,
    logo_url text,
    og_image_url text,
    favicon_url text,
    custom_slug character varying(255),
    seo_title text,
    seo_description text,
    seo_keywords text[],
    og_title text,
    og_description text,
    status character varying(32) DEFAULT 'draft'::character varying NOT NULL,
    published_at timestamp with time zone,
    expires_at timestamp with time zone,
    settings_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    variant_id bigint,
    CONSTRAINT lp_projects_status_check CHECK (((status)::text = ANY (ARRAY[('draft'::character varying)::text, ('review'::character varying)::text, ('published'::character varying)::text, ('archived'::character varying)::text])))
);


--
-- Name: TABLE lp_projects; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_projects IS 'Landing Page 專案實例，每個上線頁面一列';


--
-- Name: COLUMN lp_projects.hero_image_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_projects.hero_image_url IS 'Cloudinary URL，禁止存二進位';


--
-- Name: COLUMN lp_projects.logo_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_projects.logo_url IS 'Cloudinary URL，禁止存二進位';


--
-- Name: COLUMN lp_projects.og_image_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_projects.og_image_url IS 'Cloudinary URL，建議 1200x630 px';


--
-- Name: COLUMN lp_projects.variant_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_projects.variant_id IS '套用的樣式 variant；NULL = 使用模板預設 color_vars';


--
-- Name: lp_projects_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_projects_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_projects_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_projects_id_seq OWNED BY public.lp_projects.id;


--
-- Name: lp_template_field_options; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_template_field_options (
    id bigint NOT NULL,
    field_id bigint NOT NULL,
    option_key character varying(128) NOT NULL,
    option_label character varying(255) NOT NULL,
    price_delta_text character varying(128),
    option_value_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    thumbnail_url text,
    sort_order integer DEFAULT 0 NOT NULL,
    is_default boolean DEFAULT false NOT NULL
);


--
-- Name: TABLE lp_template_field_options; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_template_field_options IS 'select/option_group 欄位的選項定義';


--
-- Name: COLUMN lp_template_field_options.thumbnail_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_template_field_options.thumbnail_url IS 'Cloudinary 選項縮圖（色塊圖/產品圖），只存 URL';


--
-- Name: lp_template_field_options_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_template_field_options_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_template_field_options_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_template_field_options_id_seq OWNED BY public.lp_template_field_options.id;


--
-- Name: lp_template_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_template_fields (
    id bigint NOT NULL,
    template_id bigint NOT NULL,
    section_id bigint,
    field_key character varying(160) NOT NULL,
    field_label character varying(255) NOT NULL,
    field_kind character varying(64) NOT NULL,
    data_type character varying(32) DEFAULT 'string'::character varying NOT NULL,
    content_group character varying(64) NOT NULL,
    field_category character varying(64),
    default_value text,
    placeholder_text text,
    help_text text,
    validation_rules jsonb DEFAULT '{}'::jsonb NOT NULL,
    source_path character varying(255),
    jsx_prop_path character varying(255),
    sort_order integer DEFAULT 0 NOT NULL,
    is_required boolean DEFAULT false NOT NULL,
    is_repeatable boolean DEFAULT false NOT NULL,
    is_visible boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE lp_template_fields; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_template_fields IS 'Landing Page 模板的可編輯欄位定義';


--
-- Name: COLUMN lp_template_fields.field_kind; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_template_fields.field_kind IS '欄位種類:
  plain_text       — 單行文字
  long_text        — 多行文字
  rich_text        — 富文字（HTML）
  url              — URL 字串
  cloudinary_image — Cloudinary 圖片 URL（不存二進位）
  cloudinary_video — Cloudinary 影片 URL（不存二進位）
  color_hex        — CSS 顏色值
  number           — 數值
  boolean          — 開關
  select           — 單選（配合 field_options）
  option_group     — 多選規格群組（顏色/尺寸/方案）
  form_input       — 表單欄位描述器
  price_text       — 價格文字（NT$32,800）
  cta_label        — CTA 按鈕文案
  icon_name        — Icon 識別字串
  badge_text       — 徽章短文字
  stat_item        — 統計項目 JSON {value, label, unit}
  feature_item     — 功能項目 JSON {icon, title, desc}
  testimonial_item — 客戶見證 JSON {quote, author, role, avatar_url}
  faq_item         — FAQ JSON {question, answer}
  json_array       — 通用 JSON 陣列';


--
-- Name: COLUMN lp_template_fields.jsx_prop_path; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_template_fields.jsx_prop_path IS 'JSX 元件接收此欄位的 prop 路徑';


--
-- Name: lp_template_fields_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_template_fields_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_template_fields_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_template_fields_id_seq OWNED BY public.lp_template_fields.id;


--
-- Name: lp_template_sections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_template_sections (
    id bigint NOT NULL,
    template_id bigint NOT NULL,
    section_key character varying(128) NOT NULL,
    section_name character varying(255) NOT NULL,
    section_type character varying(64) NOT NULL,
    dom_selector character varying(255),
    layout_cols smallint DEFAULT 1 NOT NULL,
    layout_variant character varying(64),
    thumbnail_url text,
    text_preview text,
    is_visible_by_default boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE lp_template_sections; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_template_sections IS 'Landing Page 模板的語意化區塊定義';


--
-- Name: COLUMN lp_template_sections.thumbnail_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_template_sections.thumbnail_url IS 'Cloudinary 區塊截圖 URL';


--
-- Name: lp_template_sections_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_template_sections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_template_sections_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_template_sections_id_seq OWNED BY public.lp_template_sections.id;


--
-- Name: lp_template_variants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_template_variants (
    id bigint NOT NULL,
    template_id bigint NOT NULL,
    variant_key character varying(64) NOT NULL,
    label text NOT NULL,
    label_en text,
    color_vars jsonb DEFAULT '{}'::jsonb NOT NULL,
    preview_thumbnail text,
    is_default boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE lp_template_variants; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_template_variants IS 'Landing Page 模板的多種配色/樣式方案，套用時覆蓋 lp_templates.color_vars';


--
-- Name: COLUMN lp_template_variants.color_vars; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_template_variants.color_vars IS '{"primary":"#c5a059","bg":"#0a0a0a","surface":"#141414","text":"#fff","muted":"#888","border":"rgba(255,255,255,0.1)"}';


--
-- Name: lp_template_variants_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_template_variants_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_template_variants_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_template_variants_id_seq OWNED BY public.lp_template_variants.id;


--
-- Name: lp_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lp_templates (
    id bigint NOT NULL,
    template_code character varying(64) NOT NULL,
    source_file_name character varying(255),
    template_slug character varying(128) NOT NULL,
    page_kind character varying(64) DEFAULT 'brand_narrative'::character varying NOT NULL,
    category_tags text[] DEFAULT '{}'::text[] NOT NULL,
    page_layout character varying(64) DEFAULT 'standard'::character varying NOT NULL,
    animation_type character varying(64) DEFAULT 'aos'::character varying NOT NULL,
    brand_name character varying(255),
    html_title text,
    meta_description text,
    thumbnail_url text,
    preview_url text,
    jsx_component_key character varying(128),
    jsx_prop_schema jsonb DEFAULT '{}'::jsonb NOT NULL,
    color_vars jsonb DEFAULT '{}'::jsonb NOT NULL,
    analysis_generated_at timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL,
    is_featured boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE lp_templates; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.lp_templates IS 'Landing Page 模板定義，每份 HTML 模板對應一列';


--
-- Name: COLUMN lp_templates.thumbnail_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_templates.thumbnail_url IS 'Cloudinary 縮圖 URL，禁止存二進位，只存 URL';


--
-- Name: COLUMN lp_templates.preview_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_templates.preview_url IS 'Cloudinary 全尺寸截圖 URL（Aceternity link-preview hover 用）';


--
-- Name: COLUMN lp_templates.jsx_component_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_templates.jsx_component_key IS '對應的 React 元件 key，如 ProductShopLP';


--
-- Name: COLUMN lp_templates.color_vars; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.lp_templates.color_vars IS 'CSS :root 變數 JSON，如 {"--accent":"#ef4444"}';


--
-- Name: lp_templates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lp_templates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lp_templates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lp_templates_id_seq OWNED BY public.lp_templates.id;


--
-- Name: marquee_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.marquee_items (
    id integer NOT NULL,
    type character varying(10) NOT NULL,
    icon character varying(20) DEFAULT ''::character varying NOT NULL,
    label character varying(100) NOT NULL,
    sub character varying(200) DEFAULT ''::character varying,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    label_en text,
    sub_en text,
    CONSTRAINT marquee_items_type_check CHECK (((type)::text = ANY (ARRAY[('cert'::character varying)::text, ('stat'::character varying)::text])))
);


--
-- Name: marquee_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.marquee_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: marquee_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.marquee_items_id_seq OWNED BY public.marquee_items.id;


--
-- Name: note_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.note_pages (
    id bigint NOT NULL,
    notebook_id bigint NOT NULL,
    parent_id bigint,
    ancestors bigint[] DEFAULT '{}'::bigint[] NOT NULL,
    type character varying(10) DEFAULT 'page'::character varying NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    icon text,
    content jsonb,
    categories jsonb,
    category_id text,
    sort_order double precision DEFAULT 0 NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_by integer,
    updated_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT note_pages_type_check CHECK (((type)::text = ANY (ARRAY[('page'::character varying)::text, ('database'::character varying)::text])))
);


--
-- Name: note_pages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.note_pages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: note_pages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.note_pages_id_seq OWNED BY public.note_pages.id;


--
-- Name: notebooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notebooks (
    id bigint NOT NULL,
    client_user_id integer NOT NULL,
    course_id integer NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    root_page_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    sort_order double precision DEFAULT 0 NOT NULL
);


--
-- Name: notebooks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.notebooks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: notebooks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.notebooks_id_seq OWNED BY public.notebooks.id;


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id integer NOT NULL,
    user_id integer NOT NULL,
    type character varying(40) NOT NULL,
    title character varying(200) NOT NULL,
    body text DEFAULT ''::text,
    link character varying(500),
    icon_url text,
    metadata jsonb,
    is_read boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL
);


--
-- Name: notifications_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.notifications_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: notifications_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.notifications_id_seq OWNED BY public.notifications.id;


--
-- Name: order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_items (
    order_item_id integer NOT NULL,
    order_id integer NOT NULL,
    course_id integer NOT NULL,
    unit_price numeric(10,2) NOT NULL,
    quantity integer DEFAULT 1,
    subtotal numeric(10,2) NOT NULL
);


--
-- Name: order_items_order_item_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_items_order_item_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_items_order_item_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_items_order_item_id_seq OWNED BY public.order_items.order_item_id;


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    order_id integer NOT NULL,
    user_id integer NOT NULL,
    order_number character varying(50) NOT NULL,
    total_amount numeric(10,2) NOT NULL,
    currency character varying(3) DEFAULT 'TWD'::character varying,
    status character varying(20) DEFAULT 'pending'::character varying,
    payment_method character varying(50),
    notes text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    paid_at timestamp without time zone,
    cancelled_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT orders_status_check CHECK (((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('paid'::character varying)::text, ('cancelled'::character varying)::text, ('refunded'::character varying)::text])))
);


--
-- Name: orders_order_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.orders_order_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: orders_order_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.orders_order_id_seq OWNED BY public.orders.order_id;


--
-- Name: payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payments (
    payment_id integer NOT NULL,
    order_id integer NOT NULL,
    payment_provider character varying(50) NOT NULL,
    provider_payment_id character varying(255),
    payment_method character varying(50),
    amount numeric(10,2) NOT NULL,
    currency character varying(3) DEFAULT 'TWD'::character varying,
    status character varying(20) DEFAULT 'pending'::character varying,
    paid_at timestamp without time zone,
    failed_reason text,
    refunded_at timestamp without time zone,
    refund_amount numeric(10,2),
    raw_response jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT payments_status_check CHECK (((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('success'::character varying)::text, ('failed'::character varying)::text, ('refunded'::character varying)::text])))
);


--
-- Name: payments_payment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.payments_payment_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: payments_payment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.payments_payment_id_seq OWNED BY public.payments.payment_id;


--
-- Name: podcast_episodes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.podcast_episodes (
    id integer NOT NULL,
    title character varying(200) DEFAULT ''::character varying NOT NULL,
    description character varying(500) DEFAULT ''::character varying,
    full_description text DEFAULT ''::text,
    duration character varying(20) DEFAULT ''::character varying,
    episode_date character varying(20) DEFAULT ''::character varying,
    category character varying(30) DEFAULT 'training'::character varying NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    title_en text,
    description_en text,
    full_description_en text,
    CONSTRAINT podcast_episodes_category_check CHECK (((category)::text = ANY (ARRAY[('training'::character varying)::text, ('nutrition'::character varying)::text, ('mindset'::character varying)::text])))
);


--
-- Name: podcast_episodes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.podcast_episodes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: podcast_episodes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.podcast_episodes_id_seq OWNED BY public.podcast_episodes.id;


--
-- Name: push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_subscriptions (
    id integer NOT NULL,
    user_id integer NOT NULL,
    endpoint text NOT NULL,
    p256dh text,
    auth text,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone DEFAULT now() NOT NULL,
    provider text DEFAULT 'web'::text NOT NULL,
    CONSTRAINT push_subscriptions_provider_check CHECK ((provider = ANY (ARRAY['web'::text, 'fcm'::text])))
);


--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.push_subscriptions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.push_subscriptions_id_seq OWNED BY public.push_subscriptions.id;


--
-- Name: site_content; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_content (
    content_id integer NOT NULL,
    content_key character varying(100) NOT NULL,
    content_name character varying(200) NOT NULL,
    content_value text DEFAULT ''::text NOT NULL,
    content_type character varying(20) DEFAULT 'text'::character varying NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    content_value_en text
);


--
-- Name: site_content_content_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.site_content_content_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: site_content_content_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.site_content_content_id_seq OWNED BY public.site_content.content_id;


--
-- Name: site_popups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_popups (
    popup_id integer NOT NULL,
    popup_title character varying(200) DEFAULT ''::character varying NOT NULL,
    popup_content text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    show_once boolean DEFAULT true NOT NULL,
    start_date timestamp with time zone,
    end_date timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    popup_title_en character varying(255),
    popup_content_en text
);


--
-- Name: site_popups_popup_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.site_popups_popup_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: site_popups_popup_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.site_popups_popup_id_seq OWNED BY public.site_popups.popup_id;


--
-- Name: testimonial_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.testimonial_config (
    id integer DEFAULT 1 NOT NULL,
    interval_ms integer DEFAULT 4000 NOT NULL,
    is_published boolean DEFAULT true NOT NULL,
    card_layout character varying(20) DEFAULT 'portrait'::character varying NOT NULL,
    CONSTRAINT testimonial_config_card_layout_check CHECK (((card_layout)::text = ANY (ARRAY[('portrait'::character varying)::text, ('landscape'::character varying)::text, ('quote-grid'::character varying)::text]))),
    CONSTRAINT testimonial_config_layout_check CHECK (((card_layout)::text = ANY (ARRAY[('portrait'::character varying)::text, ('landscape'::character varying)::text]))),
    CONSTRAINT testimonial_config_single_row CHECK ((id = 1))
);


--
-- Name: COLUMN testimonial_config.card_layout; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.testimonial_config.card_layout IS '見證卡片版型：portrait（直立 coverflow）/ landscape（橫式 coverflow）/ quote-grid（三欄引言牆）';


--
-- Name: testimonial_slides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.testimonial_slides (
    id integer NOT NULL,
    image_url text NOT NULL,
    name character varying(50) DEFAULT ''::character varying NOT NULL,
    achievement character varying(100) DEFAULT ''::character varying,
    quote text DEFAULT ''::text,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    name_en text,
    achievement_en text,
    quote_en text
);


--
-- Name: testimonial_slides_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.testimonial_slides_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: testimonial_slides_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.testimonial_slides_id_seq OWNED BY public.testimonial_slides.id;


--
-- Name: traffic_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.traffic_events (
    id bigint NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    day date NOT NULL,
    path text NOT NULL,
    referrer_host text,
    source_class text NOT NULL,
    lang text,
    CONSTRAINT traffic_events_source_class_check CHECK ((source_class = ANY (ARRAY['ai'::text, 'search'::text, 'social'::text, 'direct'::text, 'other'::text])))
);


--
-- Name: TABLE traffic_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.traffic_events IS 'AEO/GEO 來源量測：每個頁面瀏覽一列。刻意不存 IP/UA/cookie，referrer 只留 host，無個資。';


--
-- Name: traffic_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.traffic_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: traffic_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.traffic_events_id_seq OWNED BY public.traffic_events.id;


--
-- Name: user_auth_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_auth_tokens (
    token_id integer NOT NULL,
    user_id integer NOT NULL,
    token_type character varying(50) NOT NULL,
    token_value text NOT NULL,
    provider character varying(50),
    expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    last_used_at timestamp without time zone
);


--
-- Name: user_auth_tokens_token_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_auth_tokens_token_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_auth_tokens_token_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_auth_tokens_token_id_seq OWNED BY public.user_auth_tokens.token_id;


--
-- Name: user_course_price_visibility; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_course_price_visibility (
    id integer NOT NULL,
    user_id integer NOT NULL,
    course_id integer NOT NULL,
    show_price boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: user_course_price_visibility_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_course_price_visibility_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_course_price_visibility_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_course_price_visibility_id_seq OWNED BY public.user_course_price_visibility.id;


--
-- Name: user_courses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_courses (
    user_course_id integer NOT NULL,
    user_id integer NOT NULL,
    course_id integer NOT NULL,
    order_id integer,
    access_granted_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    access_expires_at timestamp without time zone,
    is_active boolean DEFAULT true,
    last_accessed_at timestamp without time zone
);


--
-- Name: user_courses_user_course_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_courses_user_course_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_courses_user_course_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_courses_user_course_id_seq OWNED BY public.user_courses.user_course_id;


--
-- Name: user_presence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_presence (
    user_id integer NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    status character varying(15) DEFAULT 'offline'::character varying NOT NULL,
    CONSTRAINT user_presence_status_check CHECK (((status)::text = ANY (ARRAY[('online'::character varying)::text, ('away'::character varying)::text, ('offline'::character varying)::text])))
);


--
-- Name: user_social_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_social_accounts (
    social_account_id integer NOT NULL,
    user_id integer NOT NULL,
    provider character varying(20) NOT NULL,
    provider_user_id character varying(255) NOT NULL,
    provider_email character varying(255),
    provider_display_name character varying(255),
    provider_avatar_url text,
    google_given_name character varying(100),
    google_family_name character varying(100),
    google_locale character varying(10),
    google_email_verified boolean,
    google_hd character varying(255),
    line_status_message text,
    line_picture_url text,
    access_token text,
    refresh_token text,
    token_expires_at timestamp without time zone,
    id_token text,
    raw_profile jsonb,
    last_login_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: user_social_accounts_social_account_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_social_accounts_social_account_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_social_accounts_social_account_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_social_accounts_social_account_id_seq OWNED BY public.user_social_accounts.social_account_id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    user_id integer NOT NULL,
    auth_id uuid,
    username character varying(50) NOT NULL,
    email character varying(255) NOT NULL,
    password_hash character varying(255) NOT NULL,
    phone_number character varying(20),
    display_name character varying(100),
    avatar_url text,
    email_verified boolean DEFAULT false,
    is_active boolean DEFAULT true,
    last_login_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    deleted_at timestamp without time zone,
    avatar_base64 text,
    auth_provider character varying(20) DEFAULT 'local'::character varying
);


--
-- Name: COLUMN users.avatar_base64; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.users.avatar_base64 IS '使用者頭像 base64 字串（圓形裁剪、壓縮畫質後儲存）';


--
-- Name: users_user_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_user_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_user_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_user_id_seq OWNED BY public.users.user_id;


--
-- Name: videos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.videos (
    video_id integer NOT NULL,
    title character varying(255) NOT NULL,
    url text NOT NULL,
    type character varying(50) DEFAULT 'instagram'::character varying,
    is_visible boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    title_en character varying(255),
    description text,
    thumbnail_url text
);


--
-- Name: videos_video_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.videos_video_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: videos_video_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.videos_video_id_seq OWNED BY public.videos.video_id;


--
-- Name: vw_lp_project_resolved_fields; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_lp_project_resolved_fields AS
 SELECT p.id AS project_id,
    p.project_code,
    p.status AS project_status,
    t.id AS template_id,
    t.template_code,
    t.jsx_component_key,
    s.section_key,
    s.section_type,
    f.id AS field_id,
    f.field_key,
    f.field_label,
    f.field_kind,
    f.data_type,
    f.content_group,
    f.field_category,
    f.jsx_prop_path,
    f.is_required,
    f.is_repeatable,
    COALESCE(v.value_text, f.default_value) AS resolved_text,
        CASE
            WHEN (v.value_json <> '{}'::jsonb) THEN v.value_json
            ELSE f.validation_rules
        END AS resolved_json,
    v.cloudinary_url,
    v.cloudinary_public_id,
    v.sort_order AS value_sort_order,
    f.sort_order AS field_sort_order
   FROM ((((public.lp_projects p
     JOIN public.lp_templates t ON ((t.id = p.template_id)))
     JOIN public.lp_template_fields f ON ((f.template_id = t.id)))
     LEFT JOIN public.lp_template_sections s ON ((s.id = f.section_id)))
     LEFT JOIN public.lp_project_field_values v ON (((v.project_id = p.id) AND (v.field_id = f.id))));


--
-- Name: VIEW vw_lp_project_resolved_fields; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.vw_lp_project_resolved_fields IS '解析後的 Landing Page 欄位值，cloudinary_url 為圖片 URL（非二進位）';


--
-- Name: whispers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whispers (
    whisper_id integer NOT NULL,
    name character varying(50) NOT NULL,
    contact character varying(100) NOT NULL,
    message character varying(100) NOT NULL,
    ip_hash text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL
);


--
-- Name: whispers_whisper_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.whispers_whisper_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: whispers_whisper_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.whispers_whisper_id_seq OWNED BY public.whispers.whisper_id;


--
-- Name: admin_whitelist whitelist_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_whitelist ALTER COLUMN whitelist_id SET DEFAULT nextval('public.admin_whitelist_whitelist_id_seq'::regclass);


--
-- Name: article_comments comment_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments ALTER COLUMN comment_id SET DEFAULT nextval('public.article_comments_comment_id_seq'::regclass);


--
-- Name: article_ratings rating_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_ratings ALTER COLUMN rating_id SET DEFAULT nextval('public.article_ratings_rating_id_seq'::regclass);


--
-- Name: articles article_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles ALTER COLUMN article_id SET DEFAULT nextval('public.articles_article_id_seq'::regclass);


--
-- Name: bookings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings ALTER COLUMN id SET DEFAULT nextval('public.bookings_id_seq'::regclass);


--
-- Name: chat_messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages ALTER COLUMN id SET DEFAULT nextval('public.chat_messages_id_seq'::regclass);


--
-- Name: chat_participants id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_participants ALTER COLUMN id SET DEFAULT nextval('public.chat_participants_id_seq'::regclass);


--
-- Name: coach_availability_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_availability_rules ALTER COLUMN id SET DEFAULT nextval('public.coach_availability_rules_id_seq'::regclass);


--
-- Name: coach_profile id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_profile ALTER COLUMN id SET DEFAULT nextval('public.coach_profile_id_seq'::regclass);


--
-- Name: coach_time_off id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_time_off ALTER COLUMN id SET DEFAULT nextval('public.coach_time_off_id_seq'::regclass);


--
-- Name: content_templates template_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_templates ALTER COLUMN template_id SET DEFAULT nextval('public.content_templates_template_id_seq'::regclass);


--
-- Name: course_reviews review_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_reviews ALTER COLUMN review_id SET DEFAULT nextval('public.course_reviews_review_id_seq'::regclass);


--
-- Name: courses course_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.courses ALTER COLUMN course_id SET DEFAULT nextval('public.courses_course_id_seq'::regclass);


--
-- Name: gallery_slides id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_slides ALTER COLUMN id SET DEFAULT nextval('public.gallery_slides_id_seq'::regclass);


--
-- Name: homepage_banners banner_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.homepage_banners ALTER COLUMN banner_id SET DEFAULT nextval('public.homepage_banners_banner_id_seq'::regclass);


--
-- Name: lesson_videos id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lesson_videos ALTER COLUMN id SET DEFAULT nextval('public.lesson_videos_id_seq'::regclass);


--
-- Name: lp_leads id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_leads ALTER COLUMN id SET DEFAULT nextval('public.lp_leads_id_seq'::regclass);


--
-- Name: lp_project_field_values id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_project_field_values ALTER COLUMN id SET DEFAULT nextval('public.lp_project_field_values_id_seq'::regclass);


--
-- Name: lp_projects id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects ALTER COLUMN id SET DEFAULT nextval('public.lp_projects_id_seq'::regclass);


--
-- Name: lp_template_field_options id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_field_options ALTER COLUMN id SET DEFAULT nextval('public.lp_template_field_options_id_seq'::regclass);


--
-- Name: lp_template_fields id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_fields ALTER COLUMN id SET DEFAULT nextval('public.lp_template_fields_id_seq'::regclass);


--
-- Name: lp_template_sections id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_sections ALTER COLUMN id SET DEFAULT nextval('public.lp_template_sections_id_seq'::regclass);


--
-- Name: lp_template_variants id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_variants ALTER COLUMN id SET DEFAULT nextval('public.lp_template_variants_id_seq'::regclass);


--
-- Name: lp_templates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_templates ALTER COLUMN id SET DEFAULT nextval('public.lp_templates_id_seq'::regclass);


--
-- Name: marquee_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.marquee_items ALTER COLUMN id SET DEFAULT nextval('public.marquee_items_id_seq'::regclass);


--
-- Name: note_pages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note_pages ALTER COLUMN id SET DEFAULT nextval('public.note_pages_id_seq'::regclass);


--
-- Name: notebooks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks ALTER COLUMN id SET DEFAULT nextval('public.notebooks_id_seq'::regclass);


--
-- Name: notifications id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications ALTER COLUMN id SET DEFAULT nextval('public.notifications_id_seq'::regclass);


--
-- Name: order_items order_item_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items ALTER COLUMN order_item_id SET DEFAULT nextval('public.order_items_order_item_id_seq'::regclass);


--
-- Name: orders order_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders ALTER COLUMN order_id SET DEFAULT nextval('public.orders_order_id_seq'::regclass);


--
-- Name: payments payment_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments ALTER COLUMN payment_id SET DEFAULT nextval('public.payments_payment_id_seq'::regclass);


--
-- Name: podcast_episodes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.podcast_episodes ALTER COLUMN id SET DEFAULT nextval('public.podcast_episodes_id_seq'::regclass);


--
-- Name: push_subscriptions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions ALTER COLUMN id SET DEFAULT nextval('public.push_subscriptions_id_seq'::regclass);


--
-- Name: site_content content_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_content ALTER COLUMN content_id SET DEFAULT nextval('public.site_content_content_id_seq'::regclass);


--
-- Name: site_popups popup_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_popups ALTER COLUMN popup_id SET DEFAULT nextval('public.site_popups_popup_id_seq'::regclass);


--
-- Name: testimonial_slides id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.testimonial_slides ALTER COLUMN id SET DEFAULT nextval('public.testimonial_slides_id_seq'::regclass);


--
-- Name: traffic_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.traffic_events ALTER COLUMN id SET DEFAULT nextval('public.traffic_events_id_seq'::regclass);


--
-- Name: user_auth_tokens token_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_auth_tokens ALTER COLUMN token_id SET DEFAULT nextval('public.user_auth_tokens_token_id_seq'::regclass);


--
-- Name: user_course_price_visibility id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_course_price_visibility ALTER COLUMN id SET DEFAULT nextval('public.user_course_price_visibility_id_seq'::regclass);


--
-- Name: user_courses user_course_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_courses ALTER COLUMN user_course_id SET DEFAULT nextval('public.user_courses_user_course_id_seq'::regclass);


--
-- Name: user_social_accounts social_account_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_social_accounts ALTER COLUMN social_account_id SET DEFAULT nextval('public.user_social_accounts_social_account_id_seq'::regclass);


--
-- Name: users user_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN user_id SET DEFAULT nextval('public.users_user_id_seq'::regclass);


--
-- Name: videos video_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.videos ALTER COLUMN video_id SET DEFAULT nextval('public.videos_video_id_seq'::regclass);


--
-- Name: whispers whisper_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whispers ALTER COLUMN whisper_id SET DEFAULT nextval('public.whispers_whisper_id_seq'::regclass);


--
-- Name: admin_whitelist admin_whitelist_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_whitelist
    ADD CONSTRAINT admin_whitelist_email_key UNIQUE (email);


--
-- Name: admin_whitelist admin_whitelist_phone_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_whitelist
    ADD CONSTRAINT admin_whitelist_phone_number_key UNIQUE (phone_number);


--
-- Name: admin_whitelist admin_whitelist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_whitelist
    ADD CONSTRAINT admin_whitelist_pkey PRIMARY KEY (whitelist_id);


--
-- Name: article_comments article_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments
    ADD CONSTRAINT article_comments_pkey PRIMARY KEY (comment_id);


--
-- Name: article_ratings article_ratings_article_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_ratings
    ADD CONSTRAINT article_ratings_article_id_user_id_key UNIQUE (article_id, user_id);


--
-- Name: article_ratings article_ratings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_ratings
    ADD CONSTRAINT article_ratings_pkey PRIMARY KEY (rating_id);


--
-- Name: articles articles_article_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_article_slug_key UNIQUE (article_slug);


--
-- Name: articles articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_pkey PRIMARY KEY (article_id);


--
-- Name: bookings bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);


--
-- Name: chat_conversations chat_conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_conversations
    ADD CONSTRAINT chat_conversations_pkey PRIMARY KEY (id);


--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);


--
-- Name: chat_participants chat_participants_conversation_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_participants
    ADD CONSTRAINT chat_participants_conversation_id_user_id_key UNIQUE (conversation_id, user_id);


--
-- Name: chat_participants chat_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_participants
    ADD CONSTRAINT chat_participants_pkey PRIMARY KEY (id);


--
-- Name: coach_availability_rules coach_availability_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_availability_rules
    ADD CONSTRAINT coach_availability_rules_pkey PRIMARY KEY (id);


--
-- Name: coach_profile coach_profile_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_profile
    ADD CONSTRAINT coach_profile_pkey PRIMARY KEY (id);


--
-- Name: coach_profile coach_profile_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_profile
    ADD CONSTRAINT coach_profile_user_id_key UNIQUE (user_id);


--
-- Name: coach_time_off coach_time_off_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_time_off
    ADD CONSTRAINT coach_time_off_pkey PRIMARY KEY (id);


--
-- Name: content_templates content_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_templates
    ADD CONSTRAINT content_templates_pkey PRIMARY KEY (template_id);


--
-- Name: course_reviews course_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_reviews
    ADD CONSTRAINT course_reviews_pkey PRIMARY KEY (review_id);


--
-- Name: course_reviews course_reviews_user_id_course_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_reviews
    ADD CONSTRAINT course_reviews_user_id_course_id_key UNIQUE (user_id, course_id);


--
-- Name: courses courses_course_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.courses
    ADD CONSTRAINT courses_course_slug_key UNIQUE (course_slug);


--
-- Name: courses courses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.courses
    ADD CONSTRAINT courses_pkey PRIMARY KEY (course_id);


--
-- Name: feedback_images feedback_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_images
    ADD CONSTRAINT feedback_images_pkey PRIMARY KEY (id);


--
-- Name: feedback_messages feedback_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_pkey PRIMARY KEY (id);


--
-- Name: feedback_threads feedback_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_threads
    ADD CONSTRAINT feedback_threads_pkey PRIMARY KEY (id);


--
-- Name: gallery_config gallery_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_config
    ADD CONSTRAINT gallery_config_pkey PRIMARY KEY (id);


--
-- Name: gallery_slides gallery_slides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_slides
    ADD CONSTRAINT gallery_slides_pkey PRIMARY KEY (id);


--
-- Name: homepage_banners homepage_banners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.homepage_banners
    ADD CONSTRAINT homepage_banners_pkey PRIMARY KEY (banner_id);


--
-- Name: lesson_videos lesson_videos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lesson_videos
    ADD CONSTRAINT lesson_videos_pkey PRIMARY KEY (id);


--
-- Name: lp_leads lp_leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_leads
    ADD CONSTRAINT lp_leads_pkey PRIMARY KEY (id);


--
-- Name: lp_project_field_values lp_project_field_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_project_field_values
    ADD CONSTRAINT lp_project_field_values_pkey PRIMARY KEY (id);


--
-- Name: lp_project_field_values lp_project_field_values_project_id_field_id_sort_order_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_project_field_values
    ADD CONSTRAINT lp_project_field_values_project_id_field_id_sort_order_key UNIQUE (project_id, field_id, sort_order);


--
-- Name: lp_projects lp_projects_custom_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects
    ADD CONSTRAINT lp_projects_custom_slug_key UNIQUE (custom_slug);


--
-- Name: lp_projects lp_projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects
    ADD CONSTRAINT lp_projects_pkey PRIMARY KEY (id);


--
-- Name: lp_projects lp_projects_project_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects
    ADD CONSTRAINT lp_projects_project_code_key UNIQUE (project_code);


--
-- Name: lp_template_field_options lp_template_field_options_field_id_option_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_field_options
    ADD CONSTRAINT lp_template_field_options_field_id_option_key_key UNIQUE (field_id, option_key);


--
-- Name: lp_template_field_options lp_template_field_options_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_field_options
    ADD CONSTRAINT lp_template_field_options_pkey PRIMARY KEY (id);


--
-- Name: lp_template_fields lp_template_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_fields
    ADD CONSTRAINT lp_template_fields_pkey PRIMARY KEY (id);


--
-- Name: lp_template_fields lp_template_fields_template_id_field_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_fields
    ADD CONSTRAINT lp_template_fields_template_id_field_key_key UNIQUE (template_id, field_key);


--
-- Name: lp_template_sections lp_template_sections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_sections
    ADD CONSTRAINT lp_template_sections_pkey PRIMARY KEY (id);


--
-- Name: lp_template_sections lp_template_sections_template_id_section_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_sections
    ADD CONSTRAINT lp_template_sections_template_id_section_key_key UNIQUE (template_id, section_key);


--
-- Name: lp_template_variants lp_template_variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_variants
    ADD CONSTRAINT lp_template_variants_pkey PRIMARY KEY (id);


--
-- Name: lp_template_variants lp_template_variants_template_id_variant_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_variants
    ADD CONSTRAINT lp_template_variants_template_id_variant_key_key UNIQUE (template_id, variant_key);


--
-- Name: lp_templates lp_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_templates
    ADD CONSTRAINT lp_templates_pkey PRIMARY KEY (id);


--
-- Name: lp_templates lp_templates_source_file_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_templates
    ADD CONSTRAINT lp_templates_source_file_name_key UNIQUE (source_file_name);


--
-- Name: lp_templates lp_templates_template_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_templates
    ADD CONSTRAINT lp_templates_template_code_key UNIQUE (template_code);


--
-- Name: lp_templates lp_templates_template_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_templates
    ADD CONSTRAINT lp_templates_template_slug_key UNIQUE (template_slug);


--
-- Name: marquee_items marquee_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.marquee_items
    ADD CONSTRAINT marquee_items_pkey PRIMARY KEY (id);


--
-- Name: note_pages note_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note_pages
    ADD CONSTRAINT note_pages_pkey PRIMARY KEY (id);


--
-- Name: notebooks notebooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks
    ADD CONSTRAINT notebooks_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: order_items order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (order_item_id);


--
-- Name: orders orders_order_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_order_number_key UNIQUE (order_number);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (order_id);


--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (payment_id);


--
-- Name: podcast_episodes podcast_episodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.podcast_episodes
    ADD CONSTRAINT podcast_episodes_pkey PRIMARY KEY (id);


--
-- Name: push_subscriptions push_subscriptions_endpoint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint);


--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: site_content site_content_content_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_content
    ADD CONSTRAINT site_content_content_key_key UNIQUE (content_key);


--
-- Name: site_content site_content_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_content
    ADD CONSTRAINT site_content_pkey PRIMARY KEY (content_id);


--
-- Name: site_popups site_popups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_popups
    ADD CONSTRAINT site_popups_pkey PRIMARY KEY (popup_id);


--
-- Name: testimonial_config testimonial_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.testimonial_config
    ADD CONSTRAINT testimonial_config_pkey PRIMARY KEY (id);


--
-- Name: testimonial_slides testimonial_slides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.testimonial_slides
    ADD CONSTRAINT testimonial_slides_pkey PRIMARY KEY (id);


--
-- Name: traffic_events traffic_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.traffic_events
    ADD CONSTRAINT traffic_events_pkey PRIMARY KEY (id);


--
-- Name: user_auth_tokens user_auth_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_auth_tokens
    ADD CONSTRAINT user_auth_tokens_pkey PRIMARY KEY (token_id);


--
-- Name: user_course_price_visibility user_course_price_visibility_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_course_price_visibility
    ADD CONSTRAINT user_course_price_visibility_pkey PRIMARY KEY (id);


--
-- Name: user_course_price_visibility user_course_price_visibility_user_id_course_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_course_price_visibility
    ADD CONSTRAINT user_course_price_visibility_user_id_course_id_key UNIQUE (user_id, course_id);


--
-- Name: user_courses user_courses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_courses
    ADD CONSTRAINT user_courses_pkey PRIMARY KEY (user_course_id);


--
-- Name: user_courses user_courses_user_id_course_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_courses
    ADD CONSTRAINT user_courses_user_id_course_id_key UNIQUE (user_id, course_id);


--
-- Name: user_presence user_presence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_presence
    ADD CONSTRAINT user_presence_pkey PRIMARY KEY (user_id);


--
-- Name: user_social_accounts user_social_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_social_accounts
    ADD CONSTRAINT user_social_accounts_pkey PRIMARY KEY (social_account_id);


--
-- Name: user_social_accounts user_social_accounts_provider_provider_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_social_accounts
    ADD CONSTRAINT user_social_accounts_provider_provider_user_id_key UNIQUE (provider, provider_user_id);


--
-- Name: user_social_accounts user_social_accounts_user_id_provider_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_social_accounts
    ADD CONSTRAINT user_social_accounts_user_id_provider_key UNIQUE (user_id, provider);


--
-- Name: users users_auth_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_auth_id_key UNIQUE (auth_id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_phone_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_phone_number_key UNIQUE (phone_number);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (user_id);


--
-- Name: users users_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);


--
-- Name: videos videos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.videos
    ADD CONSTRAINT videos_pkey PRIMARY KEY (video_id);


--
-- Name: whispers whispers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whispers
    ADD CONSTRAINT whispers_pkey PRIMARY KEY (whisper_id);


--
-- Name: idx_admin_whitelist_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_whitelist_email ON public.admin_whitelist USING btree (email);


--
-- Name: idx_admin_whitelist_phone; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_whitelist_phone ON public.admin_whitelist USING btree (phone_number);


--
-- Name: idx_article_comments_article_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_comments_article_id ON public.article_comments USING btree (article_id);


--
-- Name: idx_article_comments_parent_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_comments_parent_id ON public.article_comments USING btree (parent_comment_id);


--
-- Name: idx_article_comments_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_comments_user_id ON public.article_comments USING btree (user_id);


--
-- Name: idx_article_ratings_article_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_ratings_article_id ON public.article_ratings USING btree (article_id);


--
-- Name: idx_article_ratings_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_ratings_user_id ON public.article_ratings USING btree (user_id);


--
-- Name: idx_articles_author_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_author_id ON public.articles USING btree (author_id);


--
-- Name: idx_articles_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_category ON public.articles USING btree (article_category);


--
-- Name: idx_articles_is_featured; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_is_featured ON public.articles USING btree (is_featured);


--
-- Name: idx_articles_published_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_published_at ON public.articles USING btree (published_at);


--
-- Name: idx_articles_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_slug ON public.articles USING btree (article_slug);


--
-- Name: idx_articles_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_status ON public.articles USING btree (status);


--
-- Name: idx_availability_coach_weekday; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_availability_coach_weekday ON public.coach_availability_rules USING btree (coach_id, weekday);


--
-- Name: idx_bookings_coach_start; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bookings_coach_start ON public.bookings USING btree (coach_id, start_at);


--
-- Name: idx_bookings_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bookings_status ON public.bookings USING btree (status);


--
-- Name: idx_bookings_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bookings_user ON public.bookings USING btree (user_id);


--
-- Name: idx_content_templates_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_content_templates_key ON public.content_templates USING btree (content_key);


--
-- Name: idx_conv_last_msg; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conv_last_msg ON public.chat_conversations USING btree (last_message_at DESC);


--
-- Name: idx_course_reviews_course_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_course_reviews_course_id ON public.course_reviews USING btree (course_id);


--
-- Name: idx_courses_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_courses_category ON public.courses USING btree (course_category);


--
-- Name: idx_courses_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_courses_slug ON public.courses USING btree (course_slug);


--
-- Name: idx_courses_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_courses_status ON public.courses USING btree (status);


--
-- Name: idx_feedback_images_message; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feedback_images_message ON public.feedback_images USING btree (message_id);


--
-- Name: idx_feedback_messages_thread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feedback_messages_thread ON public.feedback_messages USING btree (thread_id, created_at);


--
-- Name: idx_feedback_threads_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feedback_threads_status ON public.feedback_threads USING btree (status);


--
-- Name: idx_feedback_threads_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feedback_threads_updated ON public.feedback_threads USING btree (updated_at DESC);


--
-- Name: idx_feedback_threads_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feedback_threads_user ON public.feedback_threads USING btree (user_id);


--
-- Name: idx_homepage_banners_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_homepage_banners_active ON public.homepage_banners USING btree (is_active);


--
-- Name: idx_homepage_banners_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_homepage_banners_sort ON public.homepage_banners USING btree (sort_order);


--
-- Name: idx_lesson_loom_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lesson_loom_id ON public.lesson_videos USING btree (loom_id) WHERE (deleted_at IS NULL);


--
-- Name: idx_lesson_published_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lesson_published_sort ON public.lesson_videos USING btree (is_published, sort_order, created_at DESC) WHERE (deleted_at IS NULL);


--
-- Name: idx_lp_leads_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_leads_created ON public.lp_leads USING btree (created_at DESC);


--
-- Name: idx_lp_leads_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_leads_project ON public.lp_leads USING btree (project_id);


--
-- Name: idx_lp_leads_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_leads_status ON public.lp_leads USING btree (status);


--
-- Name: idx_lp_project_field_values_project_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_project_field_values_project_id ON public.lp_project_field_values USING btree (project_id, field_id);


--
-- Name: idx_lp_projects_course_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_projects_course_id ON public.lp_projects USING btree (course_id) WHERE (course_id IS NOT NULL);


--
-- Name: idx_lp_projects_custom_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_projects_custom_slug ON public.lp_projects USING btree (custom_slug) WHERE (custom_slug IS NOT NULL);


--
-- Name: idx_lp_projects_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_projects_status ON public.lp_projects USING btree (status, published_at DESC);


--
-- Name: idx_lp_projects_template_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_projects_template_id ON public.lp_projects USING btree (template_id, status);


--
-- Name: idx_lp_template_field_options_field_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_template_field_options_field_id ON public.lp_template_field_options USING btree (field_id, sort_order);


--
-- Name: idx_lp_template_fields_field_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_template_fields_field_kind ON public.lp_template_fields USING btree (field_kind) WHERE ((field_kind)::text = ANY (ARRAY[('cloudinary_image'::character varying)::text, ('cloudinary_video'::character varying)::text]));


--
-- Name: idx_lp_template_fields_section_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_template_fields_section_id ON public.lp_template_fields USING btree (section_id, sort_order);


--
-- Name: idx_lp_template_fields_template_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_template_fields_template_id ON public.lp_template_fields USING btree (template_id, content_group, sort_order);


--
-- Name: idx_lp_template_sections_template_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_template_sections_template_id ON public.lp_template_sections USING btree (template_id, sort_order);


--
-- Name: idx_lp_templates_category_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_templates_category_tags ON public.lp_templates USING gin (category_tags);


--
-- Name: idx_lp_templates_jsx_component_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_templates_jsx_component_key ON public.lp_templates USING btree (jsx_component_key) WHERE (jsx_component_key IS NOT NULL);


--
-- Name: idx_lp_templates_page_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lp_templates_page_kind ON public.lp_templates USING btree (page_kind, is_active, sort_order);


--
-- Name: idx_marquee_items_type_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_marquee_items_type_sort ON public.marquee_items USING btree (type, sort_order);


--
-- Name: idx_msg_conv_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_msg_conv_created ON public.chat_messages USING btree (conversation_id, created_at DESC);


--
-- Name: idx_msg_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_msg_expires ON public.chat_messages USING btree (expires_at);


--
-- Name: idx_note_pages_anc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_pages_anc ON public.note_pages USING gin (ancestors);


--
-- Name: idx_note_pages_notebook; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_pages_notebook ON public.note_pages USING btree (notebook_id) WHERE (deleted_at IS NULL);


--
-- Name: idx_note_pages_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_pages_parent ON public.note_pages USING btree (parent_id);


--
-- Name: idx_notebooks_client; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notebooks_client ON public.notebooks USING btree (client_user_id) WHERE (deleted_at IS NULL);


--
-- Name: idx_notif_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notif_expires ON public.notifications USING btree (expires_at);


--
-- Name: idx_notif_user_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notif_user_unread ON public.notifications USING btree (user_id, is_read, created_at DESC);


--
-- Name: idx_order_items_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_items_order_id ON public.order_items USING btree (order_id);


--
-- Name: idx_orders_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_number ON public.orders USING btree (order_number);


--
-- Name: idx_orders_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_status ON public.orders USING btree (status);


--
-- Name: idx_orders_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_user_id ON public.orders USING btree (user_id);


--
-- Name: idx_part_conv; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_conv ON public.chat_participants USING btree (conversation_id);


--
-- Name: idx_part_left_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_left_at ON public.chat_participants USING btree (conversation_id, user_id, left_at);


--
-- Name: idx_part_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_user ON public.chat_participants USING btree (user_id);


--
-- Name: idx_payments_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_payments_order_id ON public.payments USING btree (order_id);


--
-- Name: idx_podcast_episodes_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_podcast_episodes_sort ON public.podcast_episodes USING btree (sort_order);


--
-- Name: idx_price_visibility_course; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_price_visibility_course ON public.user_course_price_visibility USING btree (course_id);


--
-- Name: idx_price_visibility_show; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_price_visibility_show ON public.user_course_price_visibility USING btree (user_id, show_price);


--
-- Name: idx_price_visibility_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_price_visibility_user ON public.user_course_price_visibility USING btree (user_id);


--
-- Name: idx_push_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_push_provider ON public.push_subscriptions USING btree (provider);


--
-- Name: idx_push_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_push_user ON public.push_subscriptions USING btree (user_id);


--
-- Name: idx_site_content_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_site_content_key ON public.site_content USING btree (content_key);


--
-- Name: idx_site_content_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_site_content_sort ON public.site_content USING btree (sort_order);


--
-- Name: idx_social_accounts_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_social_accounts_email ON public.user_social_accounts USING btree (provider_email);


--
-- Name: idx_social_accounts_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_social_accounts_provider ON public.user_social_accounts USING btree (provider, provider_user_id);


--
-- Name: idx_social_accounts_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_social_accounts_user_id ON public.user_social_accounts USING btree (user_id);


--
-- Name: idx_time_off_coach_range; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_time_off_coach_range ON public.coach_time_off USING btree (coach_id, start_at, end_at);


--
-- Name: idx_traffic_events_day_referrer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_traffic_events_day_referrer ON public.traffic_events USING btree (day, referrer_host);


--
-- Name: idx_traffic_events_day_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_traffic_events_day_source ON public.traffic_events USING btree (day, source_class);


--
-- Name: idx_user_auth_tokens_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_auth_tokens_user_id ON public.user_auth_tokens USING btree (user_id);


--
-- Name: idx_user_courses_course_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_courses_course_id ON public.user_courses USING btree (course_id);


--
-- Name: idx_user_courses_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_courses_user_id ON public.user_courses USING btree (user_id);


--
-- Name: idx_users_auth_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_auth_id ON public.users USING btree (auth_id);


--
-- Name: idx_users_auth_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_auth_provider ON public.users USING btree (auth_provider);


--
-- Name: idx_users_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_email ON public.users USING btree (email);


--
-- Name: idx_users_username; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_username ON public.users USING btree (username);


--
-- Name: idx_videos_is_visible; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_videos_is_visible ON public.videos USING btree (is_visible);


--
-- Name: idx_videos_sort_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_videos_sort_order ON public.videos USING btree (sort_order);


--
-- Name: idx_whispers_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_whispers_expires_at ON public.whispers USING btree (expires_at);


--
-- Name: uniq_lesson_loom_id_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uniq_lesson_loom_id_active ON public.lesson_videos USING btree (loom_id) WHERE (deleted_at IS NULL);


--
-- Name: uq_notebooks_client_course; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_notebooks_client_course ON public.notebooks USING btree (client_user_id, course_id) WHERE (deleted_at IS NULL);


--
-- Name: lesson_videos lesson_videos_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER lesson_videos_set_updated_at BEFORE UPDATE ON public.lesson_videos FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: bookings set_bookings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER set_bookings_updated_at BEFORE UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: coach_profile set_coach_profile_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER set_coach_profile_updated_at BEFORE UPDATE ON public.coach_profile FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: homepage_banners set_homepage_banners_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER set_homepage_banners_updated_at BEFORE UPDATE ON public.homepage_banners FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: site_content set_site_content_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER set_site_content_updated_at BEFORE UPDATE ON public.site_content FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: site_popups set_site_popups_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER set_site_popups_updated_at BEFORE UPDATE ON public.site_popups FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: lp_leads trg_lp_leads_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_lp_leads_updated_at BEFORE UPDATE ON public.lp_leads FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: lp_project_field_values trg_lp_project_field_values_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_lp_project_field_values_updated_at BEFORE UPDATE ON public.lp_project_field_values FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: lp_projects trg_lp_projects_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_lp_projects_updated_at BEFORE UPDATE ON public.lp_projects FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: lp_template_fields trg_lp_template_fields_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_lp_template_fields_updated_at BEFORE UPDATE ON public.lp_template_fields FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: lp_templates trg_lp_templates_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_lp_templates_updated_at BEFORE UPDATE ON public.lp_templates FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: chat_messages trg_msg_touch_conv; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_msg_touch_conv AFTER INSERT ON public.chat_messages FOR EACH ROW EXECUTE FUNCTION public.touch_conversation_last_message();


--
-- Name: admin_whitelist update_admin_whitelist_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_admin_whitelist_updated_at BEFORE UPDATE ON public.admin_whitelist FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: article_comments update_article_comments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_article_comments_updated_at BEFORE UPDATE ON public.article_comments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: article_ratings update_article_ratings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_article_ratings_updated_at BEFORE UPDATE ON public.article_ratings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: articles update_articles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_articles_updated_at BEFORE UPDATE ON public.articles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: course_reviews update_course_reviews_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_course_reviews_updated_at BEFORE UPDATE ON public.course_reviews FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: courses update_courses_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_courses_updated_at BEFORE UPDATE ON public.courses FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: orders update_orders_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_orders_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: payments update_payments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_payments_updated_at BEFORE UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: user_course_price_visibility update_price_visibility_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_price_visibility_updated_at BEFORE UPDATE ON public.user_course_price_visibility FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: user_social_accounts update_social_accounts_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_social_accounts_updated_at BEFORE UPDATE ON public.user_social_accounts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: users update_users_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: videos update_videos_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_videos_updated_at BEFORE UPDATE ON public.videos FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: admin_whitelist admin_whitelist_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_whitelist
    ADD CONSTRAINT admin_whitelist_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.users(user_id);


--
-- Name: article_comments article_comments_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments
    ADD CONSTRAINT article_comments_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(article_id) ON DELETE CASCADE;


--
-- Name: article_comments article_comments_parent_comment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments
    ADD CONSTRAINT article_comments_parent_comment_id_fkey FOREIGN KEY (parent_comment_id) REFERENCES public.article_comments(comment_id);


--
-- Name: article_comments article_comments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments
    ADD CONSTRAINT article_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: article_ratings article_ratings_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_ratings
    ADD CONSTRAINT article_ratings_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(article_id) ON DELETE CASCADE;


--
-- Name: article_ratings article_ratings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_ratings
    ADD CONSTRAINT article_ratings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: articles articles_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.users(user_id);


--
-- Name: articles articles_related_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_related_course_id_fkey FOREIGN KEY (related_course_id) REFERENCES public.courses(course_id) ON DELETE SET NULL;


--
-- Name: bookings bookings_coach_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_coach_id_fkey FOREIGN KEY (coach_id) REFERENCES public.coach_profile(id) ON DELETE CASCADE;


--
-- Name: bookings bookings_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id) ON DELETE SET NULL;


--
-- Name: bookings bookings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: chat_conversations chat_conversations_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_conversations
    ADD CONSTRAINT chat_conversations_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: chat_messages chat_messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.chat_conversations(id) ON DELETE CASCADE;


--
-- Name: chat_messages chat_messages_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: chat_participants chat_participants_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_participants
    ADD CONSTRAINT chat_participants_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.chat_conversations(id) ON DELETE CASCADE;


--
-- Name: chat_participants chat_participants_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_participants
    ADD CONSTRAINT chat_participants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: coach_availability_rules coach_availability_rules_coach_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_availability_rules
    ADD CONSTRAINT coach_availability_rules_coach_id_fkey FOREIGN KEY (coach_id) REFERENCES public.coach_profile(id) ON DELETE CASCADE;


--
-- Name: coach_profile coach_profile_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_profile
    ADD CONSTRAINT coach_profile_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: coach_time_off coach_time_off_coach_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coach_time_off
    ADD CONSTRAINT coach_time_off_coach_id_fkey FOREIGN KEY (coach_id) REFERENCES public.coach_profile(id) ON DELETE CASCADE;


--
-- Name: course_reviews course_reviews_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_reviews
    ADD CONSTRAINT course_reviews_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id);


--
-- Name: course_reviews course_reviews_user_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_reviews
    ADD CONSTRAINT course_reviews_user_course_id_fkey FOREIGN KEY (user_course_id) REFERENCES public.user_courses(user_course_id);


--
-- Name: course_reviews course_reviews_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_reviews
    ADD CONSTRAINT course_reviews_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: feedback_images feedback_images_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_images
    ADD CONSTRAINT feedback_images_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.feedback_messages(id) ON DELETE CASCADE;


--
-- Name: feedback_messages feedback_messages_author_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_author_user_id_fkey FOREIGN KEY (author_user_id) REFERENCES public.users(user_id) ON DELETE SET NULL;


--
-- Name: feedback_messages feedback_messages_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.feedback_threads(id) ON DELETE CASCADE;


--
-- Name: feedback_threads feedback_threads_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_threads
    ADD CONSTRAINT feedback_threads_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: lp_leads lp_leads_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_leads
    ADD CONSTRAINT lp_leads_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.lp_projects(id) ON DELETE SET NULL;


--
-- Name: lp_project_field_values lp_project_field_values_field_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_project_field_values
    ADD CONSTRAINT lp_project_field_values_field_id_fkey FOREIGN KEY (field_id) REFERENCES public.lp_template_fields(id) ON DELETE CASCADE;


--
-- Name: lp_project_field_values lp_project_field_values_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_project_field_values
    ADD CONSTRAINT lp_project_field_values_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.lp_projects(id) ON DELETE CASCADE;


--
-- Name: lp_projects lp_projects_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects
    ADD CONSTRAINT lp_projects_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id) ON DELETE SET NULL;


--
-- Name: lp_projects lp_projects_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects
    ADD CONSTRAINT lp_projects_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.lp_templates(id) ON DELETE RESTRICT;


--
-- Name: lp_projects lp_projects_variant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_projects
    ADD CONSTRAINT lp_projects_variant_id_fkey FOREIGN KEY (variant_id) REFERENCES public.lp_template_variants(id) ON DELETE SET NULL;


--
-- Name: lp_template_field_options lp_template_field_options_field_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_field_options
    ADD CONSTRAINT lp_template_field_options_field_id_fkey FOREIGN KEY (field_id) REFERENCES public.lp_template_fields(id) ON DELETE CASCADE;


--
-- Name: lp_template_fields lp_template_fields_section_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_fields
    ADD CONSTRAINT lp_template_fields_section_id_fkey FOREIGN KEY (section_id) REFERENCES public.lp_template_sections(id) ON DELETE SET NULL;


--
-- Name: lp_template_fields lp_template_fields_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_fields
    ADD CONSTRAINT lp_template_fields_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.lp_templates(id) ON DELETE CASCADE;


--
-- Name: lp_template_sections lp_template_sections_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_sections
    ADD CONSTRAINT lp_template_sections_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.lp_templates(id) ON DELETE CASCADE;


--
-- Name: lp_template_variants lp_template_variants_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lp_template_variants
    ADD CONSTRAINT lp_template_variants_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.lp_templates(id) ON DELETE CASCADE;


--
-- Name: note_pages note_pages_notebook_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note_pages
    ADD CONSTRAINT note_pages_notebook_id_fkey FOREIGN KEY (notebook_id) REFERENCES public.notebooks(id) ON DELETE CASCADE;


--
-- Name: note_pages note_pages_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note_pages
    ADD CONSTRAINT note_pages_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.note_pages(id) ON DELETE CASCADE;


--
-- Name: notebooks notebooks_client_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks
    ADD CONSTRAINT notebooks_client_user_id_fkey FOREIGN KEY (client_user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: notebooks notebooks_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks
    ADD CONSTRAINT notebooks_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id) ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: order_items order_items_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id);


--
-- Name: order_items order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(order_id);


--
-- Name: orders orders_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: payments payments_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(order_id);


--
-- Name: push_subscriptions push_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: user_auth_tokens user_auth_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_auth_tokens
    ADD CONSTRAINT user_auth_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: user_course_price_visibility user_course_price_visibility_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_course_price_visibility
    ADD CONSTRAINT user_course_price_visibility_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id) ON DELETE CASCADE;


--
-- Name: user_course_price_visibility user_course_price_visibility_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_course_price_visibility
    ADD CONSTRAINT user_course_price_visibility_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: user_courses user_courses_course_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_courses
    ADD CONSTRAINT user_courses_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.courses(course_id);


--
-- Name: user_courses user_courses_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_courses
    ADD CONSTRAINT user_courses_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(order_id);


--
-- Name: user_courses user_courses_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_courses
    ADD CONSTRAINT user_courses_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: user_presence user_presence_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_presence
    ADD CONSTRAINT user_presence_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: user_social_accounts user_social_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_social_accounts
    ADD CONSTRAINT user_social_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: users users_auth_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_auth_id_fkey FOREIGN KEY (auth_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: homepage_banners Admin can manage banners; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can manage banners" ON public.homepage_banners USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: site_content Admin can manage site_content; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can manage site_content" ON public.site_content USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: site_popups Admin can manage site_popups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can manage site_popups" ON public.site_popups USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: content_templates Admin can manage templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can manage templates" ON public.content_templates USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_template_field_options Admin full access field options; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin full access field options" ON public.lp_template_field_options USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_template_fields Admin full access fields; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin full access fields" ON public.lp_template_fields USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_project_field_values Admin full access project values; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin full access project values" ON public.lp_project_field_values USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_projects Admin full access projects; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin full access projects" ON public.lp_projects USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_template_sections Admin full access sections; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin full access sections" ON public.lp_template_sections USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_templates Admin full access templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin full access templates" ON public.lp_templates USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: article_ratings Anyone can view article ratings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view article ratings" ON public.article_ratings FOR SELECT USING (true);


--
-- Name: articles Anyone can view published articles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view published articles" ON public.articles FOR SELECT USING ((((status)::text = 'published'::text) AND (deleted_at IS NULL)));


--
-- Name: courses Anyone can view published courses; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view published courses" ON public.courses FOR SELECT USING ((((status)::text = 'published'::text) AND (deleted_at IS NULL)));


--
-- Name: article_comments Anyone can view visible comments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view visible comments" ON public.article_comments FOR SELECT USING (((is_visible = true) AND (deleted_at IS NULL)));


--
-- Name: course_reviews Anyone can view visible reviews; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view visible reviews" ON public.course_reviews FOR SELECT USING (((is_visible = true) AND (deleted_at IS NULL)));


--
-- Name: videos Anyone can view visible videos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view visible videos" ON public.videos FOR SELECT USING ((is_visible = true));


--
-- Name: site_popups Public can read active popups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can read active popups" ON public.site_popups FOR SELECT USING ((is_active = true));


--
-- Name: homepage_banners Public can read banners; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can read banners" ON public.homepage_banners FOR SELECT USING (true);


--
-- Name: site_content Public can read site_content; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can read site_content" ON public.site_content FOR SELECT USING ((is_active = true));


--
-- Name: content_templates Public can read templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can read templates" ON public.content_templates FOR SELECT USING (true);


--
-- Name: lp_templates Public read active templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read active templates" ON public.lp_templates FOR SELECT USING ((is_active = true));


--
-- Name: lp_template_field_options Public read field options; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read field options" ON public.lp_template_field_options FOR SELECT USING ((field_id IN ( SELECT f.id
   FROM (public.lp_template_fields f
     JOIN public.lp_templates t ON ((t.id = f.template_id)))
  WHERE ((f.is_visible = true) AND (t.is_active = true)))));


--
-- Name: lp_template_fields Public read fields; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read fields" ON public.lp_template_fields FOR SELECT USING (((is_visible = true) AND (template_id IN ( SELECT lp_templates.id
   FROM public.lp_templates
  WHERE (lp_templates.is_active = true)))));


--
-- Name: lp_project_field_values Public read published project values; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read published project values" ON public.lp_project_field_values FOR SELECT USING ((project_id IN ( SELECT lp_projects.id
   FROM public.lp_projects
  WHERE ((lp_projects.status)::text = 'published'::text))));


--
-- Name: lp_projects Public read published projects; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read published projects" ON public.lp_projects FOR SELECT USING (((status)::text = 'published'::text));


--
-- Name: lp_template_sections Public read sections; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read sections" ON public.lp_template_sections FOR SELECT USING ((template_id IN ( SELECT lp_templates.id
   FROM public.lp_templates
  WHERE (lp_templates.is_active = true))));


--
-- Name: admin_whitelist Service role can manage whitelist; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Service role can manage whitelist" ON public.admin_whitelist USING (true);


--
-- Name: article_comments Users can create comments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create comments" ON public.article_comments FOR INSERT WITH CHECK ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: article_ratings Users can create own ratings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create own ratings" ON public.article_ratings FOR INSERT WITH CHECK ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: course_reviews Users can create own reviews; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create own reviews" ON public.course_reviews FOR INSERT WITH CHECK ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: article_comments Users can update own comments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own comments" ON public.article_comments FOR UPDATE USING ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: users Users can update own profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own profile" ON public.users FOR UPDATE USING ((auth.uid() = auth_id));


--
-- Name: article_ratings Users can update own ratings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own ratings" ON public.article_ratings FOR UPDATE USING ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: user_courses Users can view own courses; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own courses" ON public.user_courses FOR SELECT USING ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: orders Users can view own orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own orders" ON public.orders FOR SELECT USING ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: user_course_price_visibility Users can view own price visibility; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own price visibility" ON public.user_course_price_visibility FOR SELECT USING ((user_id IN ( SELECT u.user_id
   FROM public.users u
  WHERE (u.auth_id = auth.uid()))));


--
-- Name: users Users can view own profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own profile" ON public.users FOR SELECT USING ((auth.uid() = auth_id));


--
-- Name: user_social_accounts Users can view own social accounts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own social accounts" ON public.user_social_accounts FOR SELECT USING ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: user_auth_tokens Users can view own tokens; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own tokens" ON public.user_auth_tokens FOR SELECT USING ((user_id IN ( SELECT users.user_id
   FROM public.users
  WHERE (users.auth_id = auth.uid()))));


--
-- Name: admin_whitelist; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admin_whitelist ENABLE ROW LEVEL SECURITY;

--
-- Name: article_comments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.article_comments ENABLE ROW LEVEL SECURITY;

--
-- Name: article_ratings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.article_ratings ENABLE ROW LEVEL SECURITY;

--
-- Name: articles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.articles ENABLE ROW LEVEL SECURITY;

--
-- Name: coach_availability_rules availability_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY availability_admin_all ON public.coach_availability_rules TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: coach_availability_rules availability_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY availability_public_select ON public.coach_availability_rules FOR SELECT TO anon, authenticated USING ((is_active = true));


--
-- Name: bookings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

--
-- Name: bookings bookings_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_admin_all ON public.bookings TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: bookings bookings_no_anon; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_no_anon ON public.bookings FOR SELECT TO authenticated USING (true);


--
-- Name: chat_conversations chat_conv_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_conv_admin_all ON public.chat_conversations TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: chat_conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_messages chat_msg_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_msg_admin_all ON public.chat_messages TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: chat_participants chat_part_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_part_admin_all ON public.chat_participants TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: chat_participants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_participants ENABLE ROW LEVEL SECURITY;

--
-- Name: coach_availability_rules; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coach_availability_rules ENABLE ROW LEVEL SECURITY;

--
-- Name: coach_profile; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coach_profile ENABLE ROW LEVEL SECURITY;

--
-- Name: coach_profile coach_profile_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY coach_profile_admin_all ON public.coach_profile TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: coach_profile coach_profile_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY coach_profile_public_select ON public.coach_profile FOR SELECT TO anon, authenticated USING ((is_active = true));


--
-- Name: coach_time_off; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coach_time_off ENABLE ROW LEVEL SECURITY;

--
-- Name: content_templates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.content_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: course_reviews; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.course_reviews ENABLE ROW LEVEL SECURITY;

--
-- Name: courses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback_images; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_images ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback_threads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_threads ENABLE ROW LEVEL SECURITY;

--
-- Name: gallery_config; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.gallery_config ENABLE ROW LEVEL SECURITY;

--
-- Name: gallery_config gallery_config_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gallery_config_admin_all ON public.gallery_config TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: gallery_config gallery_config_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gallery_config_public_select ON public.gallery_config FOR SELECT TO anon, authenticated USING (true);


--
-- Name: gallery_slides; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.gallery_slides ENABLE ROW LEVEL SECURITY;

--
-- Name: gallery_slides gallery_slides_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gallery_slides_admin_all ON public.gallery_slides TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: gallery_slides gallery_slides_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gallery_slides_public_select ON public.gallery_slides FOR SELECT USING ((is_active = true));


--
-- Name: homepage_banners; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.homepage_banners ENABLE ROW LEVEL SECURITY;

--
-- Name: lesson_videos lesson_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lesson_admin_all ON public.lesson_videos TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lesson_videos; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lesson_videos ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_leads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_leads ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_leads lp_leads_admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lp_leads_admin_read ON public.lp_leads FOR SELECT TO authenticated USING (public.is_admin());


--
-- Name: lp_leads lp_leads_service_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lp_leads_service_all ON public.lp_leads TO service_role USING (true) WITH CHECK (true);


--
-- Name: lp_project_field_values; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_project_field_values ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_projects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_projects ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_template_field_options; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_template_field_options ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_template_fields; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_template_fields ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_template_sections; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_template_sections ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_template_variants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_template_variants ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_templates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lp_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: lp_template_variants lp_variants_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lp_variants_admin_all ON public.lp_template_variants USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: lp_template_variants lp_variants_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lp_variants_public_read ON public.lp_template_variants FOR SELECT USING (true);


--
-- Name: marquee_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.marquee_items ENABLE ROW LEVEL SECURITY;

--
-- Name: marquee_items marquee_items_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY marquee_items_admin_all ON public.marquee_items TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: marquee_items marquee_items_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY marquee_items_public_select ON public.marquee_items FOR SELECT USING ((is_active = true));


--
-- Name: note_pages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.note_pages ENABLE ROW LEVEL SECURITY;

--
-- Name: notebooks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notebooks ENABLE ROW LEVEL SECURITY;

--
-- Name: notifications notif_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notif_admin_all ON public.notifications TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: order_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

--
-- Name: orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

--
-- Name: payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

--
-- Name: podcast_episodes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.podcast_episodes ENABLE ROW LEVEL SECURITY;

--
-- Name: podcast_episodes podcast_episodes_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY podcast_episodes_admin_all ON public.podcast_episodes TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: podcast_episodes podcast_episodes_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY podcast_episodes_public_select ON public.podcast_episodes FOR SELECT USING ((is_active = true));


--
-- Name: user_presence presence_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY presence_admin_all ON public.user_presence TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: user_presence presence_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY presence_public_select ON public.user_presence FOR SELECT TO anon, authenticated USING (true);


--
-- Name: push_subscriptions push_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY push_admin_all ON public.push_subscriptions TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: push_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: whispers service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.whispers TO service_role USING (true) WITH CHECK (true);


--
-- Name: site_content; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.site_content ENABLE ROW LEVEL SECURITY;

--
-- Name: site_popups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.site_popups ENABLE ROW LEVEL SECURITY;

--
-- Name: testimonial_config; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.testimonial_config ENABLE ROW LEVEL SECURITY;

--
-- Name: testimonial_config testimonial_config_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY testimonial_config_admin_all ON public.testimonial_config TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: testimonial_config testimonial_config_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY testimonial_config_public_select ON public.testimonial_config FOR SELECT TO anon, authenticated USING (true);


--
-- Name: testimonial_slides; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.testimonial_slides ENABLE ROW LEVEL SECURITY;

--
-- Name: testimonial_slides testimonial_slides_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY testimonial_slides_admin_all ON public.testimonial_slides TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: testimonial_slides testimonial_slides_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY testimonial_slides_public_select ON public.testimonial_slides FOR SELECT USING ((is_active = true));


--
-- Name: coach_time_off time_off_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY time_off_admin_all ON public.coach_time_off TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: coach_time_off time_off_public_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY time_off_public_select ON public.coach_time_off FOR SELECT TO anon, authenticated USING (true);


--
-- Name: traffic_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.traffic_events ENABLE ROW LEVEL SECURITY;

--
-- Name: user_auth_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_auth_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: user_course_price_visibility; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_course_price_visibility ENABLE ROW LEVEL SECURITY;

--
-- Name: user_courses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_courses ENABLE ROW LEVEL SECURITY;

--
-- Name: user_presence; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_presence ENABLE ROW LEVEL SECURITY;

--
-- Name: user_social_accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_social_accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

--
-- Name: videos; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.videos ENABLE ROW LEVEL SECURITY;

--
-- Name: whispers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whispers ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--


